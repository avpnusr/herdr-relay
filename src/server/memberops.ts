// [lc94-p5a] Team membership server operations: members.get, the members.state push, member.add, boot settling.
// One membership operation at a time, every request an op id (16 hex, bound to type+session+form hash),
// gate before anything runs, record+prompt BEFORE member-add, then confirm via the agent link.
// Nothing here reads or writes state.json; the script does. No role text or names in argv, audit or logs.
import { createHash } from "node:crypto";
import { closeSync, constants as fsConst, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { isPaneId, isSessionName, isTabId } from "./ids.ts";
import { gateTeam } from "./teamtrust.ts";
import { TEAM_SCRIPT } from "./teamtrust.ts";
import { runScript, type Run, type RunOpts } from "./teamrun.ts";
import { TEAM_MODEL_LIST_MAX_AGE_MS, teamEnv } from "./team.ts";
import { startable } from "../shared/models.ts";
import {
  MEMBERS_MAX, FORMER_MAX, HISTORY_MAX, TEMPLATE_ID_RE, checkRoleText, isValidAvatarId, isValidDescription, isValidMemberKey,
  isValidMemberName, isValidRoleLabel, isValidThinking, parseRecord, suggestKey,
  type LeadEntry, type Member, type FormerMember, type MemberAccess, type TeamRecord,
} from "../shared/members.ts";
import { fixedPerson } from "../shared/people.ts";
import { membersStateOf, type InstructionsState, type MemberCode, type MembersState } from "../shared/membersview.ts";
import { TEAM_MODEL_RE, TEAM_PATH_RE } from "../shared/team.ts";
import type { MemberAddForm, MemberEditPatch, MemberStep, SessionSummary, SessionTree, PaneNode, MemberFactsBody, MemberFactsStatus, MemberWaitFact } from "../shared/protocol.ts";
import { isClosed, lastSent, openEntries, type QueueEvent, type QueueState } from "../shared/queue.ts";
import { appendQueue, ensureQueueDir, readQueue, readTeam } from "./queuefile.ts";
import { matchLead, matchWorker } from "./workermatch.ts";
import { FREE_IDLE_MS } from "./workerqueue.ts";
import { cutFrontMatter } from "./specialists.ts";
import type { Config } from "./config.ts";
import { isPiSessionFile, moveSessionDirAside, type MemberStore, type SeedCatalogRole, type SeedLivePane, type SeedTeamState } from "./memberstore.ts";
import type { ModelProbeReply } from "./modelprobe.ts";
import type { ModelLinkService } from "./modellink.ts";
import type { Audit } from "./audit.ts";

export const MEMBER_RATE_MAX = 30;
export const MEMBER_RATE_WINDOW_MS = 60 * 60 * 1000;
export const MEMBER_OPS_MAX = 256;
export const MEMBER_OP_TTL_MS = 10 * 60 * 1000;
export const MEMBER_CONFIRM_MS = 20_000;
export const MEMBER_CONFIRM_POLL_MS = 250;
export const MEMBER_ADD_DEADLINE_MS = 240_000; // [lc94-r6fix] one `agent start` may take 90 s and the script tries twice
const MEMBER_REMOVE_DEADLINE_MS = 60_000;
const MEMBER_SET_MODEL_DEADLINE_MS = 30_000;
const MEMBER_RESTART_DEADLINE_MS = 240_000;
const PERSONA_MAX_BYTES = 128 * 1024;
const MAX_DIRS = 32;

export interface MemberOpsHub {
  sessions(): SessionSummary[];
  tree(name: string): SessionTree | undefined;
  instanceOf?(name: string): string | undefined;
  agentSessionPath?(name: string, pane: string, instance: string): string | undefined;
  refresh?(): void;
  onList?(fn: (s: SessionSummary[]) => void): () => void;
  onTree?(name: string, fn: (t: SessionTree | { disconnected: true }) => void): () => void;
  workedAt?(name: string, pane: string): number | undefined;
  prompt?(name: string, pane: string, instance: string, gen: string, text: string, opts?: { requireEmpty?: boolean; paused?: () => boolean }): Promise<void>;
}

export interface MemberOpsDeps {
  hub: MemberOpsHub;
  store: MemberStore;
  teamsDir: string;
  cfg: Pick<Config, "teamSetupDir" | "sessionPath" | "herdrBin" | "teamAgentCap">;
  catalog: () => Promise<readonly SeedCatalogRole[] | null>;
  models?: { get(refresh?: boolean, maxAgeMs?: number): Promise<ModelProbeReply> };
  modelLink?: Pick<ModelLinkService, "get"> & Partial<Pick<ModelLinkService, "set" | "cancel" | "cancelPane" | "pendingOf">>;
  /** [lc94-p5c] the queue dir for facts, moveTo and leaving completion. */
  queueDir?: string;
  lifecycle?: { waitIdle?(timeoutMs: number): Promise<boolean>; withMutex?<T>(name: string, fn: () => Promise<T>): Promise<T> };
  templates?: { state(): Promise<import("../shared/templates.ts").TemplatesState> };
  containers?: { mode(name: string): string | undefined; teamSize?(name: string): number | undefined };
  audit?: Audit;
  env?: NodeJS.ProcessEnv;
  home?: string;
  uid?: number;
  isContainer?: (name: string) => boolean;
  overlaps?: (real: string) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  confirmMs?: number;
  pollMs?: number;
  run?: (o: RunOpts) => Run;
}

export interface MemberProgressBody { op: string; step: MemberStep; key: string }
export interface MemberResultBody { op: string; ok: boolean; key?: string; code?: MemberCode; confirmed?: boolean; activated?: string[]; waiting?: string[] }
export interface MemberAddInput {
  session: string;
  instance: string;
  op: string;
  form: MemberAddForm;
  fp?: string;
  onProgress?: (p: MemberProgressBody) => void;
  /** [lc94-p13] run from inside the lifecycle mutex (team extras) and seed a pending record from state. */
  internal?: boolean;
  /** [lc94-r11fix F5] abort the member-add script when the lifecycle op stops or hits its ceiling. */
  signal?: AbortSignal;
  /** [lc94-r11fix F5] cap the script deadline by the lifecycle op's remaining time. */
  deadlineMs?: number;
  /** [lc94-r11fix F5] hands the script abort to the caller (extraMarker) as soon as the script starts. */
  onRun?: (abort: () => Promise<void>) => void;
}

export interface MemberEditInput {
  session: string;
  instance: string;
  op: string;
  key: string;
  rev: number;
  patch: MemberEditPatch;
  fp?: string;
}
export interface MemberActivateInput { session: string; instance: string; op: string }
export interface MemberRestartInput { session: string; instance: string; op: string; key: string }
export interface MemberCheckInput { session: string; instance: string; key: string }
export interface MemberRemoveInput { session: string; instance: string; op: string; key: string; facts: string; mode: "now" | "when_free"; moveTo?: string; fp?: string }
export interface MemberKeepInput { session: string; op: string; key: string }
export type MemberTextResult = { ok: true; text: string } | { ok: false; code: MemberCode };
export interface TeamOrderInput { session: string; rev: number; sort: "manual" | "name" | "role" | "activity"; order: string[] }
export type TeamOrderResult = { ok: true } | { ok: false; code: "changed" | "failed" | "bad_request" };
export interface MemberOps {
  getState(session: string): Promise<MembersState>;
  subscribe(session: string, fn: (s: MembersState) => void): () => void;
  add(input: MemberAddInput): Promise<MemberResultBody>;
  edit(input: MemberEditInput): Promise<MemberResultBody>;
  text(session: string, key: string): Promise<MemberTextResult>;
  check(input: MemberCheckInput): Promise<MemberFactsBody>;
  remove(input: MemberRemoveInput): Promise<MemberResultBody>;
  keep(input: MemberKeepInput): Promise<MemberResultBody>;
  /** [lc94-p5c] true while a member removal script is running (queue delivery and web replies paused). */
  paused?(session: string, pane?: string, key?: string): boolean;
  /** [lc94-p5c] a former member's conversation path, from the record (read only). */
  formerPath?(session: string, key: string): Promise<{ ok: true; path: string } | { ok: false; code: MemberCode }>;
  /** [lc94-p5c] the existing queue tick / hub events call this to finish when_free removals. */
  settleLeaving?(session: string): Promise<void>;
  activate(input: MemberActivateInput): Promise<MemberResultBody>;
  restart(input: MemberRestartInput): Promise<MemberResultBody>;
  order(input: TeamOrderInput): Promise<TeamOrderResult>;
  settleJoining(): Promise<void>;
  /** [lc94-p5a] re-read and push members.state after a change made outside this module (member wiring). */
  notifyChange?(session: string): void;
}

type OpType = "member.add" | "member.edit" | "member.activate" | "member.restart" | "member.remove" | "member.keep";
type OpRecord = { type: OpType; session: string; hash: string; promise: Promise<MemberResultBody>; at: number; done: boolean };
type Target = { kind: "existing"; dir: string; prefix: string; record: TeamRecord; stateKeys: string[] } | { kind: "init"; dir: string; prefix: string; leadPane: string };
type GateResult = Awaited<ReturnType<typeof gateTeam>>;

const OP_RE = /^[0-9a-f]{16}$/;
const GEN_RE = /^[0-9a-f]{8}$/;
const safePath = (p: unknown): p is string =>
  typeof p === "string" && p.length > 0 && p.length <= 1024 && TEAM_PATH_RE.test(p) && !p.split("/").includes("..");
const isPlainForm = (f: unknown, form: MemberAddForm): boolean => typeof f === "object" && f !== null && !Array.isArray(f) && form !== null && typeof form === "object";
const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hashForm = (form: MemberAddForm): string => {
  const keys = ["name", "avatar", "role", "description", "model", "text", "template", "access", "thinking", "copyOf"] as const;
  const vals = keys.map((k) => form[k] === undefined ? null : form[k]);
  return createHash("sha256").update(JSON.stringify(vals)).digest("hex");
};
const hashParts = (parts: readonly unknown[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const hashEdit = (key: string, rev: number, patch: MemberEditPatch): string =>
  hashParts(["edit", key, rev, ["name", "avatar", "role", "description", "text", "model"].map((k) => (patch as Record<string, unknown>)[k] ?? null)]);
const parseAddOut = (stdout: string): { pane: string; tab: string } | undefined => {
  if (typeof stdout !== "string" || stdout.length > 64 * 1024) return undefined;
  const lines = stdout.trim().split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length !== 1) return undefined;
  let v: unknown;
  try { v = JSON.parse(lines[0]!); } catch { return undefined; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const ks = Object.keys(o);
  if (ks.length !== 2 || !Object.hasOwn(o, "pane") || !Object.hasOwn(o, "tab")) return undefined;
  if (typeof o.pane !== "string" || typeof o.tab !== "string" || !isPaneId(o.pane) || !isTabId(o.tab)) return undefined;
  return { pane: o.pane, tab: o.tab };
};
const leadCandidates = (tree: SessionTree | undefined): PaneNode[] => {
  if (tree === undefined) return [];
  return Object.values(tree.panes).filter((p) => p.agent === "pi");
};
const uniqueDirs = (tree: SessionTree | undefined): string[] => {
  const out: string[] = [];
  if (tree === undefined) return out;
  for (const p of Object.values(tree.panes)) {
    if (typeof p.cwd !== "string" || !p.cwd.startsWith("/") || p.cwd.includes("\0") || p.cwd.length > 1024) continue;
    if (out.includes(p.cwd)) continue;
    out.push(p.cwd);
    if (out.length >= MAX_DIRS) break;
  }
  return out;
};
const agentsCount = (list: readonly SessionSummary[], containers?: { mode(name: string): string | undefined; teamSize?(name: string): number | undefined }): number =>
  list.reduce((n, s) => {
    if (containers !== undefined && containers.mode(s.name) === "podman") {
      return s.state === "running" ? n + (containers.teamSize?.(s.name) ?? 1) : n;
    }
    return n + Object.values(s.counts).reduce((a, b) => a + b, 0);
  }, 0);
const mapGateCode = (reason: string): MemberCode => reason === "host" || reason === "overlap" ? "container" : "failed";
const mapWriteCode = (code: string): MemberCode => code === "full" ? "full" : code === "changed" ? "changed" : "failed";

export function createMemberOps(d: MemberOpsDeps): MemberOps {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? defaultSleep;
  const env = d.env ?? process.env;
  const home = d.home ?? env.HOME;
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const teamsDir = d.teamsDir.length > 1 ? d.teamsDir.replace(/\/+$/, "") : d.teamsDir;
  const pathDirs = (d.cfg.sessionPath ?? "").split(":").filter((x) => x !== "");
  const confirmMs = d.confirmMs ?? MEMBER_CONFIRM_MS;
  const pollMs = Math.max(1, d.pollMs ?? MEMBER_CONFIRM_POLL_MS);
  const runFn = d.run ?? runScript;

  const ops = new Map<string, OpRecord>();
  let active: { op: string; session: string } | undefined;
  const rate: number[] = [];
  const watchers = new Map<string, Set<(s: MembersState) => void>>();
  const seq = new Map<string, number>();
  const lastManageable = new Map<string, true | MemberCode>();
  const settlePending = new Set<string>();

  const isContainer = (session: string): boolean => d.isContainer?.(session) === true;
  const scriptPath = (): string | undefined =>
    typeof d.cfg.teamSetupDir === "string" && d.cfg.teamSetupDir !== "" ? `${d.cfg.teamSetupDir}/${TEAM_SCRIPT}` : undefined;
  const scriptEnv = (): NodeJS.ProcessEnv => ({
    ...teamEnv(env, d.cfg),
    ...(home !== undefined ? { HOME: home } : {}),
  });
  const auditOp = (event: string, session: string, key: string | undefined, result: string): void => {
    try { d.audit?.log(event, { session, key: key ?? "-", result }); } catch { /* never fatal */ }
  };
  const auditAdd = (session: string, key: string | undefined, result: string): void => auditOp("member_add", session, key, result);
  const auditResultOf = (r: MemberResultBody): string =>
    r.ok ? (r.confirmed === false ? "not_confirmed" : "ok") : (r.code ?? "failed");
  const resultOf = (op: string, o: { ok: boolean; key?: string; code?: MemberCode; confirmed?: boolean; activated?: string[]; waiting?: string[] }): MemberResultBody => ({
    op, ok: o.ok,
    ...(o.key !== undefined ? { key: o.key } : {}),
    ...(o.code !== undefined ? { code: o.code } : {}),
    ...(o.confirmed !== undefined ? { confirmed: o.confirmed } : {}),
    ...(o.activated !== undefined ? { activated: o.activated } : {}),
    ...(o.waiting !== undefined ? { waiting: o.waiting } : {}),
  });

  const runUnderMutex = async <T>(session: string, fn: () => Promise<T>): Promise<T> => {
    if (d.lifecycle?.withMutex !== undefined) return await d.lifecycle.withMutex(session, fn);
    if (d.lifecycle?.waitIdle !== undefined) {
      let free = false;
      try { free = await d.lifecycle.waitIdle(0); } catch { free = false; }
      if (!free) throw new Error("busy");
    }
    return await fn();
  };
  const lifecycleIdle = async (): Promise<boolean> => {
    if (d.lifecycle?.waitIdle === undefined) return true;
    try { return await d.lifecycle.waitIdle(0); } catch { return false; }
  };

  const takeRate = (): boolean => {
    while (rate.length > 0 && rate[0]! <= now() - MEMBER_RATE_WINDOW_MS) rate.shift();
    if (rate.length >= MEMBER_RATE_MAX) return false;
    rate.push(now());
    return true;
  };
  const checkModel = async (model: string): Promise<boolean> => {
    const ml = await d.models?.get(false, TEAM_MODEL_LIST_MAX_AGE_MS).catch(() => undefined);
    return ml !== undefined && ml.state === "ok" && now() - ml.at <= TEAM_MODEL_LIST_MAX_AGE_MS && startable(ml.list, model);
  };
  const readBounded = (file: string, maxBytes: number): string | undefined => {
    let fd: number | undefined;
    try {
      fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== uid || (st.mode & 0o022) !== 0 || st.size > maxBytes) return undefined;
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) {
        const n = readSync(fd, buf, off, st.size - off, off);
        if (n <= 0) break;
        off += n;
      }
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, off));
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* already closed */ } }
    }
  };

  const sessionSummary = (session: string): SessionSummary | undefined => d.hub.sessions().find((s) => s.name === session);
  const currentTree = (session: string): SessionTree | undefined => {
    const t = d.hub.tree(session);
    if (t === undefined) return undefined;
    if ((t as { disconnected?: true }).disconnected === true) return undefined;
    return t;
  };

  const gate = async (session: string, dir: string, catalog: readonly SeedCatalogRole[], requireState: boolean): Promise<GateResult> => gateTeam({
    host: true, dir: d.cfg.teamSetupDir!, projectDir: dir, pathDirs, uid, session, teamsDir,
    ...(home !== undefined ? { home } : {}),
    ...(d.overlaps !== undefined ? { overlaps: d.overlaps } : {}),
    catalog: catalog.map((c) => ({ key: c.key, persona: c.persona })),
    requireState,
  });

  const safeSessionFile = (session: string, pane: string, instance: string): string | undefined => {
    // [lc94-r6fix] S2: a pi session file only, and never one that a second pane claims too
    const claim = (id: string): string | undefined => {
      try { return d.hub.agentSessionPath?.(session, id, instance); } catch { return undefined; }
    };
    const p = claim(pane);
    if (!isPiSessionFile(home, p)) return undefined;
    return Object.keys(currentTree(session)?.panes ?? {}).some((id) => id !== pane && claim(id) === p) ? undefined : p;
  };

  const fastManageable = (session: string): true | MemberCode => {
    if (scriptPath() === undefined) return "off";
    if (isContainer(session)) return "container";
    // [lc94-r12fix R4] a state computed by getState wins, even when the record is missing
    const cached = lastManageable.get(session);
    if (cached !== undefined) return cached;
    const rec = d.store.read(session);
    if (rec.ok) return true;
    if (rec.code === "corrupt") return "failed";
    const tree = currentTree(session);
    if (tree === undefined) return "gone";
    const pis = leadCandidates(tree);
    if (pis.length === 0) return "no_lead";
    if (pis.length > 1) return "many_leads";
    return true;
  };

  // ---- [lc94-p16] proof of role instructions from the extension's model-switch link report ----
  // No timer and no polling: refresh after a membership operation (via refreshWatched -> getState),
  // on the hub tree event when an unconfirmed member starts working, and when the browser asks.
  type ProofEntry = { linkPromptRev: number; recordPromptRev: number; status: InstructionsState };
  const proofs = new Map<string, Map<string, ProofEntry>>();
  const ranRevs = new Map<string, Map<string, number>>();
  const proofPaneStatus = new Map<string, Map<string, string | undefined>>();
  const proofUnsubs = new Map<string, () => void>();
  // [lc94-p25] link replies land in any order: per member, which call (or tree event) decided last
  let proofTurns = 0;
  const proofDecided = new Map<string, number>();
  const decide = (session: string, key: string, turn: number): void => { proofDecided.set(`${session}/${key}`, turn); };
  const proofMapOf = (session: string): Map<string, ProofEntry> => {
    let m = proofs.get(session);
    if (m === undefined) { m = new Map(); proofs.set(session, m); }
    return m;
  };
  const paneStatusMapOf = (session: string): Map<string, string | undefined> => {
    let m = proofPaneStatus.get(session);
    if (m === undefined) { m = new Map(); proofPaneStatus.set(session, m); }
    return m;
  };
  const markRan = (session: string, key: string, rev: number): void => {
    let m = ranRevs.get(session);
    if (m === undefined) { m = new Map(); ranRevs.set(session, m); }
    m.set(key, rev);
  };
  const proofStatus = (session: string, key: string, currentRev: number): InstructionsState | undefined => {
    const e = proofs.get(session)?.get(key);
    if (e === undefined) return undefined;
    if (e.recordPromptRev === currentRev) return e.status;
    if (e.linkPromptRev < currentRev) return "next_task";
    return undefined; // mismatched newer rev: unknown, never guessed
  };
  const proofMapFor = (session: string, rec: TeamRecord): Map<string, InstructionsState> => {
    const out = new Map<string, InstructionsState>();
    for (const m of rec.members) {
      const s = proofStatus(session, m.key, m.promptRev);
      if (s !== undefined) out.set(m.key, s);
    }
    if (rec.lead.rules) {
      const s = proofStatus(session, "lead", 0);
      if (s !== undefined) out.set("lead", s);
    }
    return out;
  };
  const refreshProof = async (session: string, keys?: readonly string[]): Promise<boolean> => {
    const turn = ++proofTurns;
    const rec = d.store.read(session);
    if (!rec.ok) {
      const had = (proofs.get(session)?.size ?? 0) > 0;
      proofs.delete(session); ranRevs.delete(session); proofPaneStatus.delete(session);
      return had;
    }
    const map = proofMapOf(session);
    const wanted = (k: string): boolean => keys === undefined || keys.includes(k);
    const tree = currentTree(session);
    const statuses = paneStatusMapOf(session);
    let changed = false;
    const drop = (key: string): void => { decide(session, key, turn); if (map.delete(key)) changed = true; };
    const put = (key: string, entry: ProofEntry): void => {
      decide(session, key, turn);
      const old = map.get(key);
      if (old !== undefined && old.linkPromptRev === entry.linkPromptRev && old.recordPromptRev === entry.recordPromptRev && old.status === entry.status) return;
      map.set(key, entry);
      changed = true;
    };
    type Job = { key: string; promptRev: number; p: PaneNode; target: { session: string; pane: string; instance: string; gen: string } };
    const jobs: Job[] = [];
    for (const m of rec.record.members) {
      if (!wanted(m.key)) continue;
      const p = m.foreign === true || m.pane === undefined || tree === undefined
        ? undefined
        : (Object.hasOwn(tree.panes, m.pane) ? tree.panes[m.pane] : undefined);
      const ok = p !== undefined && p.agent === "pi" && p.agentName === m.key && typeof p.gen === "string" && GEN_RE.test(p.gen);
      if (!ok) { drop(m.key); continue; }
      statuses.set(m.pane!, p.status);
      jobs.push({ key: m.key, promptRev: m.promptRev, p, target: { session, pane: m.pane!, instance: tree!.instance, gen: p.gen! } });
    }
    if (wanted("lead")) {
      const lead = rec.record.lead;
      const p = lead.rules && tree !== undefined && Object.hasOwn(tree.panes, lead.pane) ? tree.panes[lead.pane] : undefined;
      const ok = p !== undefined && p.agent === "pi" && typeof p.gen === "string" && GEN_RE.test(p.gen);
      if (!ok) drop("lead");
      else {
        statuses.set(lead.pane, p.status);
        jobs.push({ key: "lead", promptRev: 0, p, target: { session, pane: lead.pane, instance: tree!.instance, gen: p.gen! } });
      }
    }
    if (d.modelLink === undefined) { for (const j of jobs) drop(j.key); return changed; }
    await Promise.all(jobs.map(async (job) => {
      let got: Awaited<ReturnType<ModelLinkService["get"]>> | undefined;
      try { got = await d.modelLink!.get("", job.target); } catch { got = undefined; }
      // [lc94-p25] something newer decided meanwhile: this reply changes neither the proof nor the ran marks
      if ((proofDecided.get(`${session}/${job.key}`) ?? 0) > turn) return;
      const lm = got !== undefined && got.ok ? got.state.member : undefined;
      if (lm === undefined || lm.key !== job.key) { drop(job.key); return; }
      if (lm.promptRev > job.promptRev) { drop(job.key); return; }
      let status: InstructionsState;
      if (lm.promptRev < job.promptRev) status = "next_task";
      else if (lm.applied) {
        status = "in_use";
        ranRevs.get(session)?.delete(job.key); // [lc94-r12fix R1] proof succeeded: clear the ran mark for a later reload
      }
      else {
        // current rev loaded but not yet proved applied: only a run since the change can prove failure
        const ran = ranRevs.get(session)?.get(job.key) === job.promptRev || job.p.status === "working";
        if (job.p.status === "working") markRan(session, job.key, job.promptRev);
        status = ran ? "not_confirmed" : "next_task";
      }
      put(job.key, { linkPromptRev: lm.promptRev, recordPromptRev: job.promptRev, status });
    }));
    return changed;
  };
  const dropProof = (session: string, key: string): boolean => {
    decide(session, key, ++proofTurns); // also with nothing stored yet: a reply may still be on its way
    const m = proofs.get(session);
    if (m === undefined || !m.delete(key)) return false;
    ranRevs.get(session)?.delete(key);
    return true;
  };
  const proofOnTree = async (session: string, t: SessionTree): Promise<void> => {
    const rec = d.store.read(session);
    if (!rec.ok) { ensureProofSub(session); return; }
    if (sessionSummary(session)?.state !== "running") { ensureProofSub(session); return; }
    const prev = paneStatusMapOf(session);
    const cands: Array<{ key: string; rev: number }> = [];
    let changed = false;
    const consider = (key: string, rev: number, pane: string | undefined): void => {
      if (pane === undefined) return;
      const p = Object.hasOwn(t.panes, pane) ? t.panes[pane] : undefined;
      if (p === undefined) { prev.delete(pane); return; }
      const was = prev.get(pane);
      prev.set(pane, p.status);
      if (p.status !== "working" || was === "working") return;
      // [lc94-r12fix S6] no in_use early return: a new working transition refreshes the proof
      cands.push({ key, rev });
    };
    for (const m of rec.record.members) {
      if (m.foreign === true) {
        if (dropProof(session, m.key)) changed = true;
        continue;
      }
      const p = m.pane !== undefined && Object.hasOwn(t.panes, m.pane) ? t.panes[m.pane] : undefined;
      if (p === undefined || p.agent !== "pi" || p.agentName !== m.key) {
        // [lc94-r12fix S6] no matching pi: drop the cached proof and the pane status
        if (m.pane !== undefined) prev.delete(m.pane);
        if (dropProof(session, m.key)) changed = true;
        continue;
      }
      consider(m.key, m.promptRev, m.pane);
    }
    if (rec.record.lead.rules) {
      const p = Object.hasOwn(t.panes, rec.record.lead.pane) ? t.panes[rec.record.lead.pane] : undefined;
      if (p === undefined || p.agent !== "pi") {
        prev.delete(rec.record.lead.pane);
        if (dropProof(session, "lead")) changed = true;
      } else {
        consider("lead", 0, rec.record.lead.pane);
      }
    } else {
      prev.delete(rec.record.lead.pane);
      if (dropProof(session, "lead")) changed = true;
    }
    if (cands.length > 0) {
      for (const c of cands) markRan(session, c.key, c.rev);
      await refreshProof(session, cands.map((c) => c.key));
      notify(session);
    } else if (changed) {
      notify(session);
    }
  };
  const proofSubNeeded = (session: string): boolean => {
    if (!isSessionName(session) || !d.store.read(session).ok) return false;
    return sessionSummary(session)?.state === "running";
  };
  const dropProofSub = (session: string): void => {
    const off = proofUnsubs.get(session);
    if (off === undefined) return;
    proofUnsubs.delete(session);
    try { off(); } catch { /* best effort */ }
  };
  const ensureProofSub = (session: string): void => {
    // [lc94-r12fix S8] only an existing record in a running session keeps a tree subscription
    if (!proofSubNeeded(session)) { dropProofSub(session); return; }
    if (proofUnsubs.has(session) || d.hub.onTree === undefined) return;
    const off = d.hub.onTree(session, (t) => {
      if ("disconnected" in t) { ensureProofSub(session); return; }
      void proofOnTree(session, t).catch(() => {});
    });
    proofUnsubs.set(session, off);
  };
  // [lc94-r12fix S8] the list is the truth when a session vanishes; end its proof subscription too
  d.hub.onList?.((list) => {
    for (const session of [...proofUnsubs.keys()]) {
      const sum = list.find((x) => x.name === session);
      if (sum === undefined || sum.state !== "running" || !d.store.read(session).ok) dropProofSub(session);
    }
  });

  const buildSyncState = (session: string): MembersState => {
    const manageable = fastManageable(session);
    const rec = d.store.read(session);
    if (rec.ok) return membersStateOf(rec.record, manageable, proofMapFor(session, rec.record));
    return { t: "members.state", session, rev: 0, manageable, members: [], former: [], history: [], order: [], sort: "manual" };
  };
  const bumpSeq = (session: string): void => { seq.set(session, (seq.get(session) ?? 0) + 1); };
  const notify = (session: string): void => {
    ensureProofSub(session);
    bumpSeq(session);
    const set = watchers.get(session);
    if (set === undefined || set.size === 0) return;
    let state: MembersState;
    try { state = buildSyncState(session); } catch { return; }
    for (const fn of [...set]) { try { fn(state); } catch { /* a broken watcher never breaks a change */ } }
  };

  const computeManageable = async (session: string, rec: ReturnType<MemberStore["read"]>): Promise<true | MemberCode> => {
    if (scriptPath() === undefined) return "off";
    if (isContainer(session)) return "container";
    if (!isSessionName(session)) return "failed";
    if (rec.ok === false && rec.code !== "missing") return "failed";
    if (active !== undefined) return "busy";
    const tree = currentTree(session);
    const sum = sessionSummary(session);
    if (tree === undefined || sum === undefined || sum.state !== "running") return rec.ok ? "gone" : "gone";
    if (rec.ok) {
      if (!(await lifecycleIdle())) return "busy";
      const cat = await d.catalog().catch(() => null);
      if (cat === null || cat === undefined) return "failed";
      const g = await gate(session, rec.record.dir, cat, true).catch(() => undefined);
      if (g === undefined) return "failed";
      if (g.ok && g.state !== undefined) return true;
      return g.ok === false ? mapGateCode(g.reason) : "failed";
    }
    const pis = leadCandidates(tree);
    if (pis.length === 0) return "no_lead";
    if (pis.length > 1) return "many_leads";
    const cat = await d.catalog().catch(() => null);
    if (cat === null || cat === undefined) return "failed";
    const dir = pis[0]!.cwd;
    if (!safePath(dir)) return "failed";
    // a valid state without a record still counts as an existing team (the wiring seeds it)
    for (const cdir of uniqueDirs(tree)) {
      if (!safePath(cdir)) continue;
      const g = await gate(session, cdir, cat, true).catch(() => undefined);
      if (g !== undefined && g.ok && g.state !== undefined) return true;
    }
    if (!(await lifecycleIdle())) return "busy";
    const g = await gate(session, dir, cat, false).catch(() => undefined);
    if (g === undefined) return "failed";
    if (g.ok) return g.state === undefined ? true : true;
    return mapGateCode(g.reason);
  };

  // [lc94-p25] calls overlap (subscribe, refreshWatched): the order they started in decides whose answer counts
  const asked = new Map<string, number>(), stored = new Map<string, number>();
  const getState = async (session: string): Promise<MembersState> => {
    ensureProofSub(session);
    const turn = (asked.get(session) ?? 0) + 1;
    asked.set(session, turn);
    const rec = d.store.read(session);
    // [lc94-r12fix S7] answer from the cached proof at once; refresh in the background and push afterwards
    const refresh = refreshProof(session).catch(() => false);
    const manageable = await computeManageable(session, rec);
    // [lc94-p25] a newer call already answered: this one is stale, so it stores nothing and returns what is current
    const stale = (stored.get(session) ?? 0) > turn;
    if (!stale) {
      stored.set(session, turn);
      // [lc94-r6fix] F7: "busy" ends by itself, so it is never remembered
      if (manageable === "busy") lastManageable.delete(session);
      else lastManageable.set(session, manageable);
    }
    const state = stale ? buildSyncState(session) : rec.ok
      ? membersStateOf(rec.record, manageable, proofMapFor(session, rec.record))
      : { t: "members.state" as const, session, rev: 0, manageable, members: [], former: [], history: [], order: [], sort: "manual" as const };
    void refresh.then((changed) => { if (changed) notify(session); }, () => {});
    return state;
  };

  const subscribe = (session: string, fn: (s: MembersState) => void): (() => void) => {
    let set = watchers.get(session);
    if (set === undefined) { set = new Set(); watchers.set(session, set); }
    set.add(fn);
    const s0 = seq.get(session) ?? 0;
    let live = true;
    void getState(session).then((s) => {
      if (!live) return;
      let out = s;
      if ((seq.get(session) ?? 0) !== s0) { try { out = { ...buildSyncState(session), manageable: s.manageable }; } catch { return; } }
      try { fn(out); } catch { /* ignore */ }
    }, () => {});
    return () => {
      live = false;
      const cur = watchers.get(session);
      if (cur === undefined) return;
      cur.delete(fn);
      if (cur.size === 0) watchers.delete(session);
    };
  };

  /** [lc94-r6fix] F7: after an operation every watched session gets a freshly computed state (it was "busy"). */
  const refreshWatched = (): void => {
    for (const session of [...watchers.keys()]) {
      bumpSeq(session);
      const s0 = seq.get(session);
      void getState(session).then((s) => {
        let out = s;
        if (seq.get(session) !== s0) { try { out = { ...buildSyncState(session), manageable: s.manageable }; } catch { return; } } // seq moved: a fast notify only pushed fastManageable; keep the fresh busy too
        for (const fn of [...(watchers.get(session) ?? [])]) { try { fn(out); } catch { /* ignore */ } }
      }, () => {});
    }
  };

  const updateRecord = (
    session: string, dir: string, mutate: (cur: TeamRecord) => TeamRecord | undefined,
  ): { ok: true; record: TeamRecord; changed: boolean } | { ok: false; code: MemberCode } => {
    let last: MemberCode = "failed";
    for (let i = 0; i < 3; i++) {
      const r = d.store.read(session, dir);
      if (!r.ok) return { ok: false, code: r.code === "corrupt" || r.code === "other_project" ? "failed" : last === "failed" ? "failed" : last };
      let next: TeamRecord | undefined;
      try { next = mutate(r.record); } catch { next = undefined; }
      if (next === undefined) return { ok: false, code: "failed" };
      if (next === r.record) return { ok: true, record: r.record, changed: false };
      let parsed: TeamRecord | null;
      try { parsed = parseRecord(next); } catch { parsed = null; }
      if (parsed === null) return { ok: false, code: "failed" };
      const w = d.store.write(parsed);
      if (w.ok) return { ok: true, record: w.record, changed: true };
      if (w.code === "changed") { last = "changed"; continue; }
      return { ok: false, code: mapWriteCode(w.code) };
    }
    return { ok: false, code: "changed" };
  };

  const removeMember = (session: string, dir: string, key: string): boolean => {
    const res = updateRecord(session, dir, (cur) => {
      const hasM = cur.members.some((m) => m.key === key);
      const hasO = cur.order.includes(key);
      if (!hasM && !hasO) return cur;
      return {
        ...cur,
        members: cur.members.filter((m) => m.key !== key),
        order: cur.order.filter((k) => k !== key),
      };
    });
    return res.ok;
  };

  const runRemoveScript = async (session: string, dir: string, prefix: string, key: string): Promise<import("./teamrun.ts").RunResult | undefined> => {
    const script = scriptPath();
    if (script === undefined) return undefined;
    try {
      const run = runFn({
        script, args: ["member-remove", key, "--session", session, "--dir", dir, "--prefix", prefix],
        env: scriptEnv(), deadlineMs: MEMBER_REMOVE_DEADLINE_MS, keepStdout: 4096, keepStderr: 4096,
      });
      return await run.result;
    } catch { return undefined; }
  };
  // [lc94-p20] B4: map only member-remove's fixed refusal lines to codes; never leak script text
  const removeFailureCode = (rr: import("./teamrun.ts").RunResult | undefined): MemberCode => {
    if (rr === undefined || rr.timedOut || rr.aborted) return "failed";
    if (rr.code === 75) return "busy";
    for (const raw of `${rr.stderr ?? ""}\n${rr.stdout ?? ""}`.split("\n")) {
      const line = raw.trim();
      const busy = line.includes("a program is still running in the pane");
      const unsent = line.includes("has unsent text in the terminal");
      if (!busy && !unsent) continue;
      // only the three fixed refusal shapes of member-remove: die, close guard and editor guard
      if (!line.includes("refusing to remove") && !line.includes("pane kept") && !line.includes("not sending anything")) continue;
      return busy ? "pane_busy" : "pane_text";
    }
    return "failed";
  };
  /** true only when member-remove exited 0: nothing of the member is left in herdr or state.json. */
  const removeViaScript = async (session: string, dir: string, prefix: string, key: string): Promise<boolean> => {
    const r = await runRemoveScript(session, dir, prefix, key);
    return r !== undefined && r.code === 0 && !r.timedOut && !r.aborted;
  };

  // [lc94-p5c] while member-remove runs, queue delivery and web replies to that pane are paused
  const pausingPanels = new Set<string>();
  const pausingKeys = new Set<string>();
  const leavingStopped = new Set<string>(); // [lc94-r12fix S4] session\0key: one script refusal without pi stops auto retries
  const leavingBackoff = new Map<string, { nextAt: number; last: string; tries: number }>();
  const ownerSettleReset = (session: string, key: string): void => {
    const k = `${session}\u0000${key}`;
    leavingStopped.delete(k);
    leavingBackoff.delete(k);
  };
  const pauseRemoval = (session: string, key: string, pane: string | undefined): void => {
    pausingKeys.add(`${session}\u0000${key}`);
    if (pane !== undefined) pausingPanels.add(`${session}\u0000${pane}`);
  };
  const unpauseRemoval = (session: string, key: string, pane: string | undefined): void => {
    pausingKeys.delete(`${session}\u0000${key}`);
    if (pane !== undefined) pausingPanels.delete(`${session}\u0000${pane}`);
  };
  const paused = (session: string, pane?: string, key?: string): boolean => {
    if (key !== undefined && pausingKeys.has(`${session}\u0000${key}`)) return true;
    if (pane !== undefined && pausingPanels.has(`${session}\u0000${pane}`)) return true;
    return false;
  };

  /** false only for a plain ENOENT: any other error means we cannot tell, so the team counts as there. */
  const hasState = (dir: string): boolean => {
    try { lstatSync(`${dir}/.herdr-team/state.json`); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
  };

  // [lc94-p13] team extras run inside session.new before memberWiring seeds: seed the existing state here.
  const seedExistingState = (session: string, tree: SessionTree, real: string, state: import("./queuefile.ts").Team, cat: readonly SeedCatalogRole[]): TeamRecord | undefined => {
    const panes: SeedLivePane[] = [];
    const addPane = (paneId: string, p: PaneNode | undefined, matches: boolean): void => {
      if (p === undefined) return;
      let sf: string | undefined;
      if (p.agent === "pi") {
        try { const x = d.hub.agentSessionPath?.(session, paneId, tree.instance); sf = isPiSessionFile(home, x) ? x : undefined; } catch { sf = undefined; }
      }
      panes.push({
        pane: paneId,
        ...(p.agent !== undefined ? { agent: p.agent } : {}),
        ...(p.agentName !== undefined ? { name: p.agentName } : {}),
        ...(sf !== undefined ? { sessionFile: sf } : {}),
        ...(p.tabId !== undefined ? { tab: p.tabId } : {}),
        matches,
      });
    };
    const lm = matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal });
    addPane(state.leadPane, tree.panes[state.leadPane], lm.matches === true);
    for (const [key, sr] of Object.entries(state.roles)) {
      const wm = matchWorker(tree, { pane: sr.pane, terminal: sr.terminal }, key);
      addPane(sr.pane, tree.panes[sr.pane], wm.matches === true && wm.p?.agentName === key);
    }
    const seedState: SeedTeamState = {
      prefix: state.prefix, leadPane: state.leadPane, leadTerminal: state.leadTerminal,
      variant: state.variant ?? "full", rename: state.rename ?? {},
      roles: Object.fromEntries(Object.entries(state.roles).map(([k, r]) => [k, { ...r }])),
    };
    const seeded = d.store.seed({ session, dir: real, createdSession: state.createdSession === true, state: seedState, catalog: cat.map((c) => ({ ...c })), live: { panes } });
    return seeded.ok ? seeded.record : undefined;
  };

  const add = async (input: MemberAddInput): Promise<MemberResultBody> => {
    const { session, instance, op, form } = input;
    const opOk = typeof op === "string" && OP_RE.test(op);
    if (!isSessionName(session) || !opOk || typeof instance !== "string" || instance.length === 0 || instance.length > 128 || !isPlainForm(form, form) || typeof form !== "object" || form === null) {
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    // boundary re-check: the protocol parser already did this, memberops never trusts its input either
    if (typeof form.name !== "string" || !isValidMemberName(form.name) || !isValidRoleLabel(form.role) || !isValidAvatarId(form.avatar)) {
      return resultOf(op, { ok: false, code: "name" });
    }
    if (!checkRoleText(form.text).ok || (form.description !== undefined && !isValidDescription(form.description))) {
      return resultOf(op, { ok: false, code: "text" });
    }
    if (typeof form.model !== "string" || form.model.length === 0 || form.model.length > 101 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/.test(form.model)) {
      return resultOf(op, { ok: false, code: "model" });
    }
    if (form.template !== undefined && (typeof form.template !== "string" || !TEMPLATE_ID_RE.test(form.template))) return resultOf(op, { ok: false, code: "failed" });
    if (form.access !== undefined && form.access !== "read" && form.access !== "write") return resultOf(op, { ok: false, code: "failed" });
    if (form.thinking !== undefined && !isValidThinking(form.thinking)) return resultOf(op, { ok: false, code: "failed" });
    if (input.signal?.aborted === true) return resultOf(op, { ok: false, code: "failed" }); // [lc94-r11fix F5] stopped before starting
    // op store: same id + same type/session/form returns the running or finished result; any mismatch = changed
    const cutoff = now() - MEMBER_OP_TTL_MS;
    for (const [id, rec] of ops) if (now() - rec.at >= MEMBER_OP_TTL_MS) ops.delete(id);
    const hash = hashForm(form);
    const seen = ops.get(op);
    if (seen !== undefined) {
      if (seen.type !== "member.add" || seen.session !== session || seen.hash !== hash) return resultOf(op, { ok: false, code: "changed" });
      return seen.promise.then((r) => ({ ...r }));
    }
    if (active !== undefined) return resultOf(op, { ok: false, code: "busy" });
    if (ops.size >= MEMBER_OPS_MAX) {
      const oldest = [...ops.entries()].sort((a, b) => a[1].at - b[1].at).find(([, r]) => r.done);
      if (oldest !== undefined) ops.delete(oldest[0]);
    }

    let resolveResult!: (r: MemberResultBody) => void;
    const promise = new Promise<MemberResultBody>((res) => { resolveResult = res; });
    const entry: OpRecord = { type: "member.add", session, hash, promise, at: now(), done: false };
    ops.set(op, entry);
    active = { op, session };
    let key: string | undefined;
    let undoStarted: (() => Promise<void>) | undefined; // set once the script may have run
    let finished = false;
    const finish = (o: { ok: boolean; key?: string; code?: MemberCode; confirmed?: boolean }): MemberResultBody => {
      const r = resultOf(op, o);
      if (finished) return r;
      finished = true;
      auditAdd(session, key, auditResultOf(r));
      entry.at = now();
      entry.done = true;
      if (active?.op === op) active = undefined;
      refreshWatched();
      resolveResult(r);
      return r;
    };

    try {
      const work = async (): Promise<MemberResultBody> => {
      // [lc94-p5b F5] the whole membership operation holds lifecycle's mutex and counts in runningOps
      const script = scriptPath();
      if (script === undefined) return finish({ ok: false, code: "off" });
      if (isContainer(session)) return finish({ ok: false, code: "container" });
      const sum = sessionSummary(session);
      const tree = currentTree(session);
      if (tree === undefined || sum === undefined || sum.state !== "running") return finish({ ok: false, code: "gone" });
      const curInstance = d.hub.instanceOf?.(session) ?? tree.instance;
      if (instance !== curInstance) return finish({ ok: false, code: "changed" });

      const rec = d.store.read(session);
      if (rec.ok === false && rec.code !== "missing") return finish({ ok: false, code: "failed" });
      const cat = await d.catalog().catch(() => null);
      if (cat === null || cat === undefined) return finish({ ok: false, code: "failed" });

      let target: Target | undefined;
      let refusal: MemberCode | undefined;
      if (rec.ok) {
        const g = await gate(session, rec.record.dir, cat, true).catch(() => undefined);
        if (g === undefined) refusal = "failed";
        else if (g.ok) {
          if (g.state !== undefined) target = { kind: "existing", dir: rec.record.dir, prefix: rec.record.prefix, record: rec.record, stateKeys: Object.keys(g.state.roles) };
          else refusal = "failed";
        } else refusal = mapGateCode(g.reason);
      } else {
        // record missing: first look for a valid existing team state (the wiring should have seeded it; never init over one)
        let hadState: { real: string; state: import("./queuefile.ts").Team } | undefined;
        for (const cdir of uniqueDirs(tree)) {
          if (!safePath(cdir)) continue;
          const g = await gate(session, cdir, cat, true).catch(() => undefined);
          if (g !== undefined && g.ok && g.state !== undefined) { hadState = { real: g.real, state: g.state }; break; }
        }
        if (hadState !== undefined) {
          if (input.internal !== true) refusal = "failed";
          else {
            // [lc94-p13] extras during session.new: the wiring has not seeded the record yet
            const seeded = seedExistingState(session, tree, hadState.real, hadState.state, cat);
            if (seeded !== undefined) target = { kind: "existing", dir: seeded.dir, prefix: seeded.prefix, record: seeded, stateKeys: Object.keys(hadState.state.roles) };
            else refusal = "failed";
          }
        } else {
          const pis = leadCandidates(tree);
          if (pis.length === 0) refusal = "no_lead";
          else if (pis.length > 1) refusal = "many_leads";
          else {
            const dir = pis[0]!.cwd;
            if (!safePath(dir)) refusal = "failed";
            else {
              const g = await gate(session, dir, cat, false).catch(() => undefined);
              if (g === undefined) refusal = "failed";
              else if (g.ok) {
                if (g.state === undefined) target = { kind: "init", dir: g.real, prefix: session, leadPane: pis[0]!.paneId };
                else refusal = "failed";
              } else refusal = mapGateCode(g.reason);
            }
          }
        }
      }
      if (target === undefined) return finish({ ok: false, code: refusal ?? "failed" });
      const existingRec = target.kind === "existing" ? target.record : undefined;

      const taken = new Set<string>(["lead"]);
      for (const c of cat) taken.add(c.key); // B2: every script-table key is taken, added members never get one
      if (existingRec !== undefined) {
        for (const m of existingRec.members) taken.add(m.key);
        for (const f of existingRec.former) taken.add(f.key);
      }
      // [lc94-r6fix] S1: never a key that someone already holds, or member-remove after a failure closes their pane
      if (target.kind === "existing") for (const k of target.stateKeys) taken.add(k);
      for (const p of Object.values((currentTree(session) ?? tree).panes)) if (p.agentName !== undefined) taken.add(p.agentName);
      // [lc94-p5b] template copies come from the server-side template, never from the browser
      let access: MemberAccess = "write";
      let thinking: Member["thinking"] = "medium";
      let keyBase = form.role;
      if (form.template !== undefined) {
        let st: import("../shared/templates.ts").TemplatesState | undefined;
        try { st = await d.templates?.state(); } catch { st = undefined; }
        if (st === undefined) return finish({ ok: false, code: "failed" });
        const hitPersonal = st.personal.find((x) => x.id === form.template);
        const hitBuiltin = hitPersonal === undefined ? st.builtins.find((x) => x.id === form.template) : undefined;
        if (hitPersonal !== undefined) {
          access = hitPersonal.access;
          thinking = hitPersonal.thinking;
        } else if (hitBuiltin !== undefined) {
          access = hitBuiltin.access;
          thinking = isValidThinking(hitBuiltin.thinking) ? hitBuiltin.thinking : "medium";
          keyBase = form.template; // [lc94-p5b B] built-in id only; personal templates use the role label
        } else {
          return finish({ ok: false, code: "failed" });
        }
      }
      // [lc94-p5c DUPLICATE] copyOf: access and thinking come from the duplicated member; template wins when both are given
      if (form.copyOf !== undefined) {
        if (typeof form.copyOf !== "string" || !isValidMemberKey(form.copyOf)) return finish({ ok: false, code: "failed" });
        const src = existingRec?.members.find((m) => m.key === form.copyOf);
        if (src === undefined || src.foreign === true) return finish({ ok: false, code: "failed" });
        if (form.template === undefined) {
          access = src.access;
          thinking = src.thinking;
        }
      }
      key = suggestKey(keyBase, taken);
      const emit = (step: MemberStep): void => {
        try { input.onProgress?.({ op, step, key: key! }); } catch { /* never fatal */ }
      };
      emit("check");
      const formName = form.name.toLowerCase();
      const names = new Set<string>();
      if (existingRec !== undefined) {
        names.add(existingRec.lead.name.toLowerCase());
        for (const m of existingRec.members) names.add(m.name.toLowerCase());
      } else {
        const lead = fixedPerson("lead");
        if (lead !== undefined) names.add(lead.name.toLowerCase());
      }
      if (names.has(formName)) return finish({ ok: false, key, code: "name" });

      // rate: 30 membership operations per hour, separate from team start
      while (rate.length > 0 && rate[0]! <= now() - MEMBER_RATE_WINDOW_MS) rate.shift();
      if (rate.length >= MEMBER_RATE_MAX) return finish({ ok: false, key, code: "rate" });
      // agent cap as at team start: existing running agents + the new one
      if (d.cfg.teamAgentCap > 0 && agentsCount(d.hub.sessions(), d.containers) + 1 > d.cfg.teamAgentCap) return finish({ ok: false, key, code: "cap" });
      if (existingRec !== undefined && existingRec.members.length >= MEMBERS_MAX) return finish({ ok: false, key, code: "full" });
      const ml = await d.models?.get(false, TEAM_MODEL_LIST_MAX_AGE_MS).catch(() => undefined);
      if (ml === undefined || ml.state !== "ok" || now() - ml.at > TEAM_MODEL_LIST_MAX_AGE_MS || !startable(ml.list, form.model)) {
        return finish({ ok: false, key, code: "model" });
      }
      const member: Member = {
        key, name: form.name, avatar: form.avatar, role: form.role,
        ...(form.description !== undefined ? { description: form.description } : {}),
        access, model: form.model, thinking, prompt: { from: "own" }, promptRev: 1,
        state: "joining", joinedAt: now(),
        ...(form.template !== undefined ? { template: form.template } : {}),
      };
      rate.push(now());

      // step 2: prompt file, then the joining entry (the script reads the record before starting pi)
      let wroteRecord = false;
      if (target.kind === "existing") {
        const before = d.store.read(session, target.dir);
        if (!before.ok) return finish({ ok: false, key, code: before.code === "corrupt" || before.code === "other_project" ? "failed" : "failed" });
        const wt = d.store.writeText(session, key, form.text, { dir: target.dir, rev: before.record.rev });
        if (!wt.ok) return finish({ ok: false, key, code: wt.code === "changed" ? "changed" : wt.code === "bad" ? "text" : "failed" });
        let added = false;
        for (let i = 0; i < 3 && !added; i++) {
          const cur = d.store.read(session, target.dir);
          if (!cur.ok) { d.store.deleteText(session, key); return finish({ ok: false, key, code: "failed" }); }
          if (cur.record.members.some((m) => m.key === key)) { d.store.deleteText(session, key); return finish({ ok: false, key, code: "changed" }); }
          const parsed = parseRecord({ ...cur.record, order: [...cur.record.order, key], members: [...cur.record.members, member] });
          if (parsed === null) { d.store.deleteText(session, key); return finish({ ok: false, key, code: "failed" }); }
          const w = d.store.write(parsed);
          if (w.ok) { added = true; wroteRecord = true; break; }
          if (w.code === "changed") continue;
          d.store.deleteText(session, key);
          return finish({ ok: false, key, code: mapWriteCode(w.code) });
        }
        if (!added) { d.store.deleteText(session, key); return finish({ ok: false, key, code: "changed" }); }
      } else {
        const wt = d.store.writeText(session, key, form.text, { dir: target.dir, rev: 0 });
        if (!wt.ok) return finish({ ok: false, key, code: wt.code === "changed" ? "changed" : wt.code === "bad" ? "text" : "failed" });
        const lead = fixedPerson("lead");
        const sf = safeSessionFile(session, target.leadPane, tree.instance);
        const leadEntry: LeadEntry = {
          name: lead?.name ?? "Milo", avatar: lead?.avatar ?? "milo", pane: target.leadPane, rules: false,
          ...(sf !== undefined ? { sessionFile: sf } : {}),
        };
        const newRec = parseRecord({
          v: 1, session, dir: target.dir, prefix: target.prefix, rev: 0, order: [key], sort: "manual",
          lead: leadEntry, members: [member], former: [], history: [],
        });
        if (newRec === null) { d.store.deleteText(session, key); return finish({ ok: false, key, code: "failed" }); }
        const w = d.store.write(newRec);
        if (!w.ok) { d.store.deleteText(session, key); return finish({ ok: false, key, code: mapWriteCode(w.code) }); }
        wroteRecord = true;
      }
      lastManageable.set(session, true);
      notify(session);

      // [lc94-r6fix] F1: member-remove needs the entry in the record, and the entry goes only when nothing can be
      // left running. An --init record stays whenever state.json exists (else the next add refuses the team).
      const undo = async (ran: boolean): Promise<void> => {
        const removed = !ran || await removeViaScript(session, target!.dir, target!.prefix, key!);
        const noTeam = target!.kind === "init" && !hasState(target!.dir);
        if (removed || noTeam) {
          try { d.store.deleteText(session, key!); } catch { /* best effort */ }
          if (noTeam) { try { d.store.deleteRecord(session, target!.dir); } catch { /* best effort */ } }
          else removeMember(session, target!.dir, key!);
        }
        notify(session);
      };
      undoStarted = () => undo(true);
      const failStarted = async (code: MemberCode): Promise<MemberResultBody> => {
        await undo(true);
        return finish({ ok: false, key, code });
      };

      emit("start");
      const args = ["member-add", key, "--session", session, "--dir", target.dir, "--prefix", target.prefix,
        ...(target.kind === "init" ? ["--init", "--lead-pane", target.leadPane] : [])];
      let rr;
      let onAbort: (() => void) | undefined;
      try {
        const deadlineMs = input.deadlineMs !== undefined && Number.isFinite(input.deadlineMs)
          ? Math.max(0, Math.min(MEMBER_ADD_DEADLINE_MS, Math.floor(input.deadlineMs)))
          : MEMBER_ADD_DEADLINE_MS;
        const run = runFn({ script, args, env: scriptEnv(), deadlineMs, keepStdout: 4096 });
        const abortRun = (): Promise<void> => run.abort();
        try { input.onRun?.(abortRun); } catch { /* a broken observer must not kill the add */ }
        if (input.signal !== undefined) {
          onAbort = () => { void abortRun().catch(() => {}); };
          if (input.signal.aborted) onAbort();
          else input.signal.addEventListener("abort", onAbort, { once: true });
        }
        rr = await run.result;
      } catch {
        return await failStarted("start_failed");
      } finally {
        if (onAbort !== undefined) input.signal?.removeEventListener("abort", onAbort);
      }
      if (rr.code === 75) { // the team lock is taken: the script did nothing
        await undo(false);
        return finish({ ok: false, key, code: "busy" });
      }
      if (rr.code !== 0 || rr.timedOut || rr.aborted) return await failStarted("start_failed");
      const out = parseAddOut(rr.stdout);
      if (out === undefined) return await failStarted("start_failed");
      // record the pane and tab at once: the extension can bind after the record has the pane
      const paneUpd = updateRecord(session, target.dir, (cur) => {
        const idx = cur.members.findIndex((m) => m.key === key);
        if (idx < 0) return undefined;
        const old = cur.members[idx]!;
        const sf = safeSessionFile(session, out.pane, currentTree(session)?.instance ?? instance);
        const nextM: Member = {
          ...old, pane: out.pane, tab: out.tab,
          ...(sf !== undefined ? { sessionFile: sf } : {}),
        };
        if (old.pane === nextM.pane && old.tab === nextM.tab && old.sessionFile === nextM.sessionFile) return cur;
        const members = cur.members.slice(); members[idx] = nextM;
        return { ...cur, members };
      });
      if (!paneUpd.ok) return await failStarted(paneUpd.code === "busy" ? "busy" : "start_failed");
      if (paneUpd.changed) { notify(session); }
      let liveRecord = paneUpd.record;

      emit("confirm");
      const deadline = now() + confirmMs;
      const maxIter = Math.max(1, Math.ceil(confirmMs / pollMs)) + 1;
      let agentSeen = false;
      let confirmed = false;
      let sfStored = liveRecord.members.find((m) => m.key === key)?.sessionFile !== undefined;
      for (let i = 0;; i++) {
        const t = currentTree(session);
        const p = t?.panes[out.pane];
        const here = t !== undefined && p !== undefined && p.agent === "pi" && p.agentName === key;
        if (t !== undefined) agentSeen = here; // [lc94-r6fix] F6: as of the latest tree, never "once seen"
        if (here) {
          if (!sfStored) {
            const sf = safeSessionFile(session, out.pane, t.instance);
            if (sf !== undefined) {
              const u = updateRecord(session, target.dir, (cur) => {
                const idx = cur.members.findIndex((m) => m.key === key);
                if (idx < 0) return undefined;
                const old = cur.members[idx]!;
                if (old.sessionFile === sf) return cur;
                const members = cur.members.slice(); members[idx] = { ...old, sessionFile: sf };
                return { ...cur, members };
              });
              if (u.ok) { liveRecord = u.record; sfStored = true; if (u.changed) notify(session); }
            }
          }
          if (d.modelLink === undefined) break; // no link channel: joined, not confirmed
          if (typeof p.gen === "string" && GEN_RE.test(p.gen)) {
            let got: Awaited<ReturnType<ModelLinkService["get"]>>;
            try {
              got = await d.modelLink.get(input.fp ?? "", { session, pane: out.pane, instance: t.instance, gen: p.gen });
            } catch { got = { ok: false, code: "failed" }; }
            if (got.ok && got.state.member !== undefined && got.state.member.key === key && got.state.member.promptRev === 1) {
              confirmed = true;
              break;
            }
          }
        }
        if (i + 1 >= maxIter || now() >= deadline) break;
        const rem = deadline - now();
        const waitMs = rem > 0 ? Math.min(pollMs, rem) : pollMs;
        await sleep(waitMs);
      }

      if (!agentSeen) return await failStarted("not_confirmed");
      // step 5: active + history row; silent extension still joins, confirmed:false
      const act = updateRecord(session, target.dir, (cur) => {
        const idx = cur.members.findIndex((m) => m.key === key);
        if (idx < 0) return undefined;
        const old = cur.members[idx]!;
        const members = cur.members.slice();
        members[idx] = { ...old, state: "active" };
        const history = [...cur.history, { at: now(), kind: "joined" as const, key: key! }].slice(-HISTORY_MAX);
        return { ...cur, members, history };
      });
      if (!act.ok) return await failStarted("failed");
      undoStarted = undefined;
      if (act.changed) notify(session);
      return finish({ ok: true, key, confirmed });
      };
      return await (input.internal === true ? work() : runUnderMutex(session, work));
    } catch (err) {
      if (err instanceof Error && err.message === "busy") return finish({ ok: false, code: "busy" });
      if (undoStarted !== undefined) {
        try { await undoStarted(); } catch { /* the entry stays for the boot settle */ }
      } else if (key !== undefined) {
        try { d.store.deleteText(session, key); } catch { /* best effort */ }
        const rec2 = d.store.read(session);
        if (rec2.ok && rec2.record.members.some((m) => m.key === key)) { removeMember(session, rec2.record.dir, key); notify(session); }
      }
      return finish({ ok: false, ...(key !== undefined ? { key } : {}), code: "failed" });
    }
  };

  type TeamCtx = { rec: TeamRecord; tree: SessionTree; script: string; state: import("./queuefile.ts").Team };
  const resolveTeam = async (session: string, instance: string): Promise<{ ok: true; ctx: TeamCtx } | { ok: false; code: MemberCode }> => {
    const script = scriptPath();
    if (script === undefined) return { ok: false, code: "off" };
    if (isContainer(session)) return { ok: false, code: "container" };
    const sum = sessionSummary(session);
    const tree = currentTree(session);
    if (tree === undefined || sum === undefined || sum.state !== "running") return { ok: false, code: "gone" };
    const curInstance = d.hub.instanceOf?.(session) ?? tree.instance;
    if (instance !== curInstance) return { ok: false, code: "changed" };
    const rec = d.store.read(session);
    if (!rec.ok) return { ok: false, code: "failed" };
    const cat = await d.catalog().catch(() => null);
    if (cat === null || cat === undefined) return { ok: false, code: "failed" };
    const g = await gate(session, rec.record.dir, cat, true).catch(() => undefined);
    if (g === undefined) return { ok: false, code: "failed" };
    if (!g.ok) return { ok: false, code: mapGateCode(g.reason) };
    if (g.state === undefined) return { ok: false, code: "failed" };
    return { ok: true, ctx: { rec: rec.record, tree, script, state: g.state } };
  };

  type OpFinish = (o: { ok: boolean; key?: string; code?: MemberCode; confirmed?: boolean; activated?: string[]; waiting?: string[] }) => MemberResultBody;
  const startMemberOp = (
    type: OpType, session: string, op: string, hash: string, event: string,
    body: (ctx: { setKey: (k: string | undefined) => void; finish: OpFinish }) => Promise<void>,
  ): Promise<MemberResultBody> => {
    for (const [id, rec] of ops) if (now() - rec.at >= MEMBER_OP_TTL_MS) ops.delete(id);
    const seen = ops.get(op);
    if (seen !== undefined) {
      if (seen.type !== type || seen.session !== session || seen.hash !== hash) return Promise.resolve(resultOf(op, { ok: false, code: "changed" }));
      return seen.promise.then((r) => ({ ...r }));
    }
    if (active !== undefined) return Promise.resolve(resultOf(op, { ok: false, code: "busy" }));
    if (ops.size >= MEMBER_OPS_MAX) {
      const oldest = [...ops.entries()].sort((a, b) => a[1].at - b[1].at).find(([, r]) => r.done);
      if (oldest !== undefined) ops.delete(oldest[0]);
    }
    let resolveResult!: (r: MemberResultBody) => void;
    const promise = new Promise<MemberResultBody>((res) => { resolveResult = res; });
    const entry: OpRecord = { type, session, hash, promise, at: now(), done: false };
    ops.set(op, entry);
    active = { op, session };
    let key: string | undefined;
    let finished = false;
    const finish: OpFinish = (o) => {
      const r = resultOf(op, o);
      if (finished) return r;
      finished = true;
      auditOp(event, session, key, auditResultOf(r));
      entry.at = now();
      entry.done = true;
      if (active?.op === op) active = undefined;
      refreshWatched();
      resolveResult(r);
      return r;
    };
    void (async () => {
      try {
        await runUnderMutex(session, async () => {
          await body({ setKey: (k) => { key = k; }, finish });
        });
      } catch (err) {
        if (!finished) finish({ ok: false, ...(key !== undefined ? { key } : {}), code: err instanceof Error && err.message === "busy" ? "busy" : "failed" });
      }
    })();
    return promise;
  };

  const applyLiveModel = async (session: string, tree: SessionTree, pane: string, op: string, fp: string, targetModel: string, key: string): Promise<"applied" | "pending" | "not"> => {
    if (d.modelLink?.set === undefined || pane === "") return "not";
    const p = tree.panes[pane];
    if (p === undefined || p.agent !== "pi" || typeof p.gen !== "string" || !GEN_RE.test(p.gen)) return "not";
    let got: Awaited<ReturnType<ModelLinkService["get"]>>;
    try { got = await d.modelLink.get(fp, { session, pane, instance: tree.instance, gen: p.gen }); } catch { return "not"; }
    if (!got.ok || got.state.current === null) return "not";
    const slash = targetModel.indexOf("/");
    if (slash <= 0 || slash === targetModel.length - 1) return "not";
    const to = { provider: targetModel.slice(0, slash), model: targetModel.slice(slash + 1) };
    const from = got.state.current;
    const cancelPending = async (): Promise<void> => {
      const pend = got.pending ?? (got.state.pending !== undefined ? { id: got.state.pending.id } : undefined);
      if (pend === undefined || d.modelLink?.cancel === undefined) return;
      try { await d.modelLink.cancel({ session, pane, instance: tree.instance, gen: p.gen!, id: pend.id }, fp); } catch { /* best effort */ }
    };
    if (from.provider === to.provider && from.model === to.model) {
      await cancelPending(); // [r9 R2] switching back to the running model cancels a waiting switch
      return "applied";
    }
    const rec = d.store.read(session);
    if (!rec.ok) return "not";
    const g2 = await gate(session, rec.record.dir, (await d.catalog().catch(() => null)) ?? [], true).catch(() => undefined);
    // [lc94-r10fix N4] read the tree after the gate await; require the recorded terminal and the gen match
    const t2 = currentTree(session);
    if (t2 === undefined || t2.instance !== tree.instance) return "not";
    const term = g2 !== undefined && g2.ok ? (key === "lead" ? g2.state?.leadTerminal : g2.state?.roles[key]?.terminal) : undefined;
    const p2 = Object.hasOwn(t2.panes, pane) ? t2.panes[pane] : undefined;
    if (term === undefined) return "not"; // [lc94-r10fix N4] no recorded terminal: never match by name
    const matched = key === "lead" ? matchLead(t2, { pane, terminal: term }).matches : matchWorker(t2, { pane, terminal: term }, key).matches;
    // [lc94-r10fix P1-3] a working member is allowed; `when:"settled"` waits for the turn to finish
    if (!matched || p2 === undefined || p2.gen !== p.gen) return "not";
    const id = createHash("sha256").update(`member:${op}:${pane}`).digest("hex").slice(0, 16);
    let ev: import("./modellink.ts").ModelSetEvent | undefined;
    try {
      await d.modelLink.set(
        { session, pane, instance: t2.instance, gen: p2.gen, id, from, to, when: "settled" },
        { fp, onEvent: (e) => { ev = e; } },
      );
    } catch { return "not"; }
    if (ev?.kind === "applied") return "applied";
    if (ev?.kind === "pending" || ev === undefined) return "pending"; // no event = the link accepted the switch
    return "not";
  };

  const edit = async (input: MemberEditInput): Promise<MemberResultBody> => {
    const { session, instance, op, key, rev, patch } = input ?? ({} as MemberEditInput);
    if (!isSessionName(session) || typeof op !== "string" || !OP_RE.test(op) || typeof instance !== "string" || instance.length === 0 || instance.length > 128
      || (key !== "lead" && !isValidMemberKey(key)) || !Number.isSafeInteger(rev) || rev < 0 || typeof patch !== "object" || patch === null || Array.isArray(patch)) {
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    const p = patch as Record<string, unknown>;
    const allowed = ["name", "avatar", "role", "description", "text", "model"];
    if (Object.keys(p).length === 0 || Object.keys(p).some((k) => !allowed.includes(k))) return resultOf(op, { ok: false, code: "failed" });
    if (Object.hasOwn(p, "name") && !isValidMemberName(p.name)) return resultOf(op, { ok: false, code: "name" });
    if (Object.hasOwn(p, "avatar") && !isValidAvatarId(p.avatar)) return resultOf(op, { ok: false, code: "name" });
    if (Object.hasOwn(p, "role") && !isValidRoleLabel(p.role)) return resultOf(op, { ok: false, code: "name" });
    if (Object.hasOwn(p, "description") && p.description !== "" && !isValidDescription(p.description)) return resultOf(op, { ok: false, code: "text" });
    if (Object.hasOwn(p, "text") && (typeof p.text !== "string" || !checkRoleText(p.text).ok)) return resultOf(op, { ok: false, code: "text" });
    if (Object.hasOwn(p, "model") && (typeof p.model !== "string" || !TEAM_MODEL_RE.test(p.model))) return resultOf(op, { ok: false, code: "model" });
    const hash = hashEdit(key, rev, patch);
    return startMemberOp("member.edit", session, op, hash, "member_edit", async ({ setKey, finish }) => {
      setKey(key);
      const t = await resolveTeam(session, instance);
      if (!t.ok) { finish({ ok: false, key, code: t.code }); return; }
      const cur = t.ctx.rec;
      if (cur.rev !== rev) { finish({ ok: false, key, code: "changed" }); return; }
      if (key === "lead") {
        if (p.role !== undefined || p.description !== undefined || p.text !== undefined) { finish({ ok: false, key, code: "lead" }); return; }
        if (p.name !== undefined && typeof p.name === "string") {
          const ln = p.name.toLowerCase();
          if (cur.members.some((m) => m.name.toLowerCase() === ln)) { finish({ ok: false, key, code: "name" }); return; }
        }
        if (p.model !== undefined && typeof p.model === "string" && !(await checkModel(p.model))) { finish({ ok: false, key, code: "model" }); return; }
        if (!takeRate()) { finish({ ok: false, key, code: "rate" }); return; }
        const newName = typeof p.name === "string" ? p.name : cur.lead.name;
        const newAvatar = typeof p.avatar === "string" ? p.avatar as Member["avatar"] : cur.lead.avatar;
        if (newName !== cur.lead.name || newAvatar !== cur.lead.avatar) {
          const parsed = parseRecord({ ...cur, lead: { ...cur.lead, name: newName, avatar: newAvatar } });
          if (parsed === null) { finish({ ok: false, key, code: "failed" }); return; }
          const w = d.store.write(parsed);
          if (!w.ok) { finish({ ok: false, key, code: mapWriteCode(w.code) }); return; }
          notify(session);
        }
        if (typeof p.model === "string") {
          const res = await applyLiveModel(session, currentTree(session) ?? t.ctx.tree, cur.lead.pane, op, input.fp ?? "", p.model, "lead");
          if (res === "not") { finish({ ok: false, key, code: "failed" }); return; } // [r9 R3]
        }
        finish({ ok: true, key });
        return;
      }
      const idx = cur.members.findIndex((m) => m.key === key);
      if (idx < 0) { finish({ ok: false, key, code: "gone" }); return; }
      const old = cur.members[idx]!;
      // [r9 P1-1 B27] foreign members: only name, avatar, role and description may change, never text or model
      if (old.foreign === true && (p.text !== undefined || p.model !== undefined)) { finish({ ok: false, key, code: "failed" }); return; }
      if (p.name !== undefined && typeof p.name === "string") {
        const ln = p.name.toLowerCase();
        if (ln !== old.name.toLowerCase() && (cur.lead.name.toLowerCase() === ln || cur.members.some((m) => m.key !== key && m.name.toLowerCase() === ln))) {
          finish({ ok: false, key, code: "name" }); return;
        }
      }
      if (p.model !== undefined && typeof p.model === "string" && !(await checkModel(p.model))) { finish({ ok: false, key, code: "model" }); return; }
      if (!takeRate()) { finish({ ok: false, key, code: "rate" }); return; }
      let next: Member = { ...old };
      const fields: string[] = [];
      if (typeof p.name === "string" && p.name !== old.name) { next = { ...next, name: p.name }; fields.push("name"); }
      if (typeof p.avatar === "string" && p.avatar !== old.avatar) { next = { ...next, avatar: p.avatar as Member["avatar"] }; fields.push("avatar"); }
      if (typeof p.role === "string" && p.role !== old.role) { next = { ...next, role: p.role }; fields.push("role"); }
      if (p.description !== undefined) {
        const nd = typeof p.description === "string" && p.description !== "" ? p.description : undefined;
        if (nd !== old.description) {
          const { description: _drop, ...rest } = next;
          next = nd === undefined ? rest : { ...next, description: nd };
          fields.push("description");
        }
      }
      let textChanged = false;
      if (typeof p.text === "string") {
        next = { ...next, prompt: { from: "own" }, promptRev: old.promptRev + 1 };
        fields.push("text");
        textChanged = true;
      }
      let modelChanged = false;
      if (typeof p.model === "string" && (old.model !== p.model || old.modelRecorded === true)) {
        const { modelRecorded: _mr, ...rest } = next;
        next = { ...rest, model: p.model };
        fields.push("model");
        modelChanged = true;
      }
      // [r9 R8] parse the new record BEFORE writing the prompt, and restore the old prompt if the record write fails
      const history = [...cur.history, ...(fields.length > 0 ? [{ at: now(), kind: "edited" as const, key, fields }] : [])].slice(-HISTORY_MAX);
      const nextRec = fields.length > 0 ? parseRecord({ ...cur, members: cur.members.map((m, i) => i === idx ? next : m), history }) : cur;
      if (nextRec === null) { finish({ ok: false, key, code: "failed" }); return; }
      let oldOwnText: string | undefined;
      if (textChanged) {
        if (old.prompt.from === "own") { const rt = d.store.readText(session, key); if (rt.ok) oldOwnText = rt.text; }
        const wt = d.store.writeText(session, key, p.text as string, { dir: cur.dir, rev: cur.rev });
        if (!wt.ok) { finish({ ok: false, key, code: wt.code === "changed" ? "changed" : wt.code === "bad" ? "text" : "failed" }); return; }
      }
      if (fields.length > 0) {
        const w = d.store.write(nextRec);
        if (!w.ok) {
          if (textChanged) {
            if (oldOwnText !== undefined) { try { d.store.writeText(session, key, oldOwnText, { dir: cur.dir, rev: cur.rev }); } catch { /* best effort */ } }
            else { try { d.store.deleteText(session, key); } catch { /* best effort */ } }
          }
          finish({ ok: false, key, code: mapWriteCode(w.code) }); return;
        }
        notify(session);
      }
      if (modelChanged) {
        try {
          const run = runFn({
            script: t.ctx.script,
            args: ["set-model", key, next.model, "--session", session, "--dir", cur.dir, "--prefix", cur.prefix],
            env: scriptEnv(), deadlineMs: MEMBER_SET_MODEL_DEADLINE_MS, keepStdout: 0,
          });
          await run.result; // the saved record value stays even when the script fails
        } catch { /* saved value stays; mismatch panel shows */ }
        await applyLiveModel(session, currentTree(session) ?? t.ctx.tree, next.pane ?? old.pane ?? "", op, input.fp ?? "", next.model, key);
      }
      finish({ ok: true, key });
    });
  };

  const text = async (session: string, key: string): Promise<MemberTextResult> => {
    if (!isSessionName(session) || (key !== "lead" && !isValidMemberKey(key))) return { ok: false, code: "failed" };
    if (key === "lead") return { ok: false, code: "lead" };
    const rec = d.store.read(session);
    if (!rec.ok) return { ok: false, code: "failed" };
    const m = rec.record.members.find((x) => x.key === key);
    if (m === undefined) return { ok: false, code: "gone" };
    if (m.prompt.from === "own") {
      const r = d.store.readText(session, key);
      if (r.ok) return { ok: true, text: r.text };
      return { ok: false, code: r.code === "missing" ? "gone" : "failed" };
    }
    if (home === undefined) return { ok: false, code: "failed" };
    const content = readBounded(`${home}/.pi/agent/agents/${m.prompt.persona}.md`, PERSONA_MAX_BYTES);
    if (content === undefined) return { ok: false, code: "gone" };
    const body = cutFrontMatter(content); // [r9 R9] never show the front matter header
    if (body === undefined) return { ok: false, code: "failed" };
    return { ok: true, text: body };
  };

  const activate = async (input: MemberActivateInput): Promise<MemberResultBody> => {
    const { session, instance, op } = input ?? ({} as MemberActivateInput);
    if (!isSessionName(session) || typeof op !== "string" || !OP_RE.test(op) || typeof instance !== "string" || instance.length === 0 || instance.length > 128) {
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    return startMemberOp("member.activate", session, op, hashParts(["activate"]), "member_activate", async ({ finish }) => {
      const t = await resolveTeam(session, instance);
      if (!t.ok) { finish({ ok: false, code: t.code }); return; }
      if (d.hub.prompt === undefined) { finish({ ok: false, code: "failed" }); return; }
      if (!takeRate()) { finish({ ok: false, code: "rate" }); return; }
      const activated: string[] = [];
      const waiting: string[] = [];
      const tryReload = async (key: string, pane: string | undefined, nameOk: boolean, terminal: string | undefined): Promise<void> => {
        // [r9 P2-1] per pane take the tree again right before typing and require the recorded terminal match + idle|done
        const treeNow = currentTree(session);
        if (treeNow === undefined) { waiting.push(key); return; }
        const p = pane !== undefined && Object.hasOwn(treeNow.panes, pane) ? treeNow.panes[pane] : undefined;
        if (pane === undefined || p === undefined || p.agent !== "pi" || !nameOk || typeof p.gen !== "string" || !GEN_RE.test(p.gen)) {
          waiting.push(key); return;
        }
        if (terminal === undefined) { waiting.push(key); return; } // [lc94-r10fix N4] never match by name
        const matched = key === "lead" ? matchLead(treeNow, { pane, terminal }).matches : matchWorker(treeNow, { pane, terminal }, key).matches;
        if (!matched || p.status !== "idle" && p.status !== "done") { waiting.push(key); return; }
        try {
          await d.hub.prompt!(session, pane, treeNow.instance, p.gen, "/reload", { requireEmpty: true });
          activated.push(key);
        } catch { waiting.push(key); }
      };
      // the lead runs the same extension and is reloaded with the team
      const leadName = t.ctx.tree.panes[t.ctx.rec.lead.pane]?.agentName;
      await tryReload("lead", t.ctx.rec.lead.pane, leadName === undefined || leadName === "lead" || leadName === "pi" || leadName === `${t.ctx.rec.prefix}.lead`, t.ctx.state.leadTerminal);
      for (const m of t.ctx.rec.members) {
        if (m.state !== "active") continue;
        if (m.foreign === true) continue; // [r9 P1-1 B27] never touch a foreign member
        await tryReload(m.key, m.pane, t.ctx.tree.panes[m.pane ?? ""]?.agentName === m.key, t.ctx.state.roles[m.key]?.terminal);
      }
      finish({ ok: true, ...(activated.length > 0 ? { activated } : {}), ...(waiting.length > 0 ? { waiting } : {}) });
    });
  };

  const restart = async (input: MemberRestartInput): Promise<MemberResultBody> => {
    const { session, instance, op, key } = input ?? ({} as MemberRestartInput);
    if (!isSessionName(session) || typeof op !== "string" || !OP_RE.test(op) || typeof instance !== "string" || instance.length === 0 || instance.length > 128
      || (key !== "lead" && !isValidMemberKey(key))) {
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    return startMemberOp("member.restart", session, op, hashParts(["restart", key]), "member_restart", async ({ setKey, finish }) => {
      setKey(key);
      if (key === "lead") { finish({ ok: false, key, code: "lead" }); return; }
      const t = await resolveTeam(session, instance);
      if (!t.ok) { finish({ ok: false, key, code: t.code }); return; }
      if (!takeRate()) { finish({ ok: false, key, code: "rate" }); return; }
      const m = t.ctx.rec.members.find((x) => x.key === key);
      if (m === undefined) { finish({ ok: false, key, code: "gone" }); return; }
      if (m.foreign === true) { finish({ ok: false, key, code: "failed" }); return; } // [lc94-r10fix N3] never relaunch a foreign member
      if (m.state !== "active" || m.pane === undefined) { finish({ ok: false, key, code: "failed" }); return; }
      const p = t.ctx.tree.panes[m.pane];
      if (p === undefined) { finish({ ok: false, key, code: "gone" }); return; }
      if (p.agent === "pi") { finish({ ok: false, key, code: p.status === "working" ? "working" : "failed" }); return; }
      if (p.agent !== undefined) { finish({ ok: false, key, code: "failed" }); return; }
      let rr;
      try {
        const run = runFn({
          script: t.ctx.script,
          args: ["relaunch", "--keep", key, "--session", session, "--dir", t.ctx.rec.dir, "--prefix", t.ctx.rec.prefix],
          env: scriptEnv(), deadlineMs: MEMBER_RESTART_DEADLINE_MS, keepStdout: 4096,
        });
        rr = await run.result;
      } catch { finish({ ok: false, key, code: "failed" }); return; }
      if (rr.code === 75) { finish({ ok: false, key, code: "busy" }); return; }
      if (rr.code !== 0 || rr.timedOut || rr.aborted) { finish({ ok: false, key, code: "failed" }); return; }
      finish({ ok: true, key });
    });
  };

  const order = async (input: TeamOrderInput): Promise<TeamOrderResult> => {
    const { session, rev, sort, order: ord } = input ?? ({} as TeamOrderInput);
    if (!isSessionName(session) || !Number.isSafeInteger(rev) || rev < 0 || !["manual", "name", "role", "activity"].includes(sort as string) || !Array.isArray(ord)) {
      return { ok: false, code: "bad_request" };
    }
    // [r9 R12] no mutex: one synchronous read + write with the rev check
    try {
      const r = d.store.read(session);
      if (!r.ok) return { ok: false, code: "failed" };
      if (r.record.rev !== rev) return { ok: false, code: "changed" };
      const keys = new Set(r.record.members.map((m) => m.key));
      if (ord.length !== r.record.members.length || new Set(ord).size !== ord.length || ord.some((k) => !keys.has(k))) return { ok: false, code: "bad_request" };
      if (r.record.sort === sort && ord.every((k, i) => r.record.order[i] === k)) return { ok: true };
      const parsed = parseRecord({ ...r.record, sort, order: [...ord] });
      if (parsed === null) return { ok: false, code: "failed" };
      const w = d.store.write(parsed);
      if (!w.ok) return { ok: false, code: w.code === "changed" ? "changed" : "failed" };
      notify(session);
      return { ok: true };
    } catch {
      return { ok: false, code: "failed" };
    }
  };

  // ---- [lc94-p5c] member.check / member.remove / member.keep -------------------------------
  // [lc94-r10fix P2-4] undefined = no queue dir / unreadable / too_large: NOT an empty queue
  const readQState = (session: string): { ok: true; q: QueueState } | { ok: false } => {
    if (d.queueDir === undefined) return { ok: false };
    const r = readQueue(d.queueDir, session);
    return r !== undefined && r.state === "ok" ? { ok: true, q: r.q } : { ok: false };
  };
  const paneOfMember = (session: string, tree: SessionTree | undefined, m: Member, state?: import("./queuefile.ts").Team): { pane?: string; p?: PaneNode; matched: boolean; mismatch: boolean } => {
    const recPane = m.pane;
    const statePane = state?.roles[m.key]?.pane;
    // [lc94-r10fix N5] a record pane that disagrees with state.json is never "gone" or matched
    const mismatch = recPane !== undefined && statePane !== undefined && recPane !== statePane;
    const pane = recPane ?? statePane;
    if (tree === undefined || pane === undefined) return { pane, matched: false, mismatch };
    if (mismatch) return { pane, matched: false, mismatch };
    const term = state?.roles[m.key]?.terminal;
    const p = Object.hasOwn(tree.panes, pane) ? tree.panes[pane] : undefined;
    if (p === undefined || p.agent !== "pi" || p.agentName !== m.key) return { pane, p, matched: false, mismatch };
    // [lc94-r11fix F6] no recorded terminal is never matched by name (unknown; a missing pane is still gone above)
    return { pane, p, matched: term !== undefined && matchWorker(tree, { pane, terminal: term }, m.key).matches, mismatch };
  };
  // [lc94-r10fix P1-1/P2-5] open work: real open assigns plus a sent (undone) brief with no assign (untitled);
  // a queued titled brief (entryId set, sentAt undefined) is NOT open work.
  const openAssignTasks = (q: QueueState | undefined, key: string): string[] => {
    if (q === undefined) return [];
    const out = new Set<string>();
    for (const a of q.assigns) {
      if (a.worker !== key || isClosed(a) || a.dropped) continue;
      if (a.entryId !== undefined && a.sentAt === undefined) continue;
      out.add(a.task);
    }
    const ls = lastSent(q, key);
    if (ls !== undefined && !isClosed(ls)) out.add(ls.task);
    return [...out].sort();
  };
  const factsOf = (session: string, tree: SessionTree | undefined, m: Member, state: import("./queuefile.ts").Team | undefined, q: QueueState): {
    status: MemberFactsStatus; openAssignments: string[]; queuedBriefs: string[]; waitsFor: MemberWaitFact[]; handoffs: string[]; hash: string;
  } => {
    const { pane, p, matched, mismatch } = paneOfMember(session, tree, m, state);
    let status: MemberFactsStatus;
    if (m.state === "joining") status = "joining";
    // [lc94-r10fix N5] gone needs a KNOWN pane id and no record/state disagreement
    else if (pane === undefined || mismatch) status = "unknown";
    else if (p === undefined || p.agent !== "pi") status = "gone"; // [lc94-p13] positive evidence: recorded pane gone or no pi in it
    else if (!matched || p.status === undefined) status = "unknown";
    else if (p.status === "idle" || p.status === "done") status = p.status;
    else if (p.status === "working") status = "working";
    else if (p.status === "blocked") status = "blocked";
    else status = "unknown";
    const openAssignments = openAssignTasks(q, m.key);
    const queuedBriefs = openEntries(q, m.key).map((e) => e.task || e.brief).sort();
    const waitsFor: MemberWaitFact[] = [];
    for (const [w, v] of q.waits) if (v.on === m.key) waitsFor.push({ worker: w, text: v.text });
    waitsFor.sort((a, b) => a.worker.localeCompare(b.worker) || a.text.localeCompare(b.text));
    const handoffs = q.assigns.filter((a) => a.from === m.key && !isClosed(a) && !a.dropped).map((a) => a.task).sort();
    const hash = createHash("sha256").update(JSON.stringify([status, openAssignments, queuedBriefs, waitsFor, handoffs])).digest("hex");
    return { status, openAssignments, queuedBriefs, waitsFor, handoffs, hash };
  };
  const factsHash = (f: { status: MemberFactsStatus; openAssignments: string[]; queuedBriefs: string[]; waitsFor: MemberWaitFact[]; handoffs: string[] }): string =>
    createHash("sha256").update(JSON.stringify([f.status, f.openAssignments, f.queuedBriefs, f.waitsFor, f.handoffs])).digest("hex");

  const formerPath = async (session: string, key: string): Promise<{ ok: true; path: string } | { ok: false; code: MemberCode }> => {
    if (!isSessionName(session) || !isValidMemberKey(key)) return { ok: false, code: "failed" };
    const rec = d.store.read(session);
    if (!rec.ok) return { ok: false, code: "failed" };
    const f = rec.record.former.find((x) => x.key === key);
    if (f === undefined) return { ok: false, code: "gone" };
    if (!isPiSessionFile(home, f.sessionFile)) return { ok: false, code: "gone" };
    return { ok: true, path: f.sessionFile };
  };

  const check = async (input: MemberCheckInput): Promise<MemberFactsBody> => {
    const { session, instance, key } = input ?? ({} as MemberCheckInput);
    if (!isSessionName(session) || typeof instance !== "string" || instance.length === 0 || instance.length > 128 || (key !== "lead" && !isValidMemberKey(key))) {
      return { t: "member.facts", session, key, ok: false, code: "failed" };
    }
    if (key === "lead") return { t: "member.facts", session, key, ok: false, code: "lead" };
    const sum = sessionSummary(session);
    const tree = currentTree(session);
    if (sum === undefined || sum.state !== "running" || tree === undefined) return { t: "member.facts", session, key, ok: false, code: "gone" };
    const curInstance = d.hub.instanceOf?.(session) ?? tree.instance;
    if (instance !== curInstance) return { t: "member.facts", session, key, ok: false, code: "changed" };
    const rec = d.store.read(session);
    if (!rec.ok) return { t: "member.facts", session, key, ok: false, code: "failed" };
    const m = rec.record.members.find((x) => x.key === key);
    if (m === undefined) return { t: "member.facts", session, key, ok: false, code: "gone" };
    if (m.foreign === true) return { t: "member.facts", session, key, ok: false, code: "failed" }; // [r9 P1-1 B27]
    let state: import("./queuefile.ts").Team | undefined;
    const cat = await d.catalog().catch(() => null);
    if (cat !== null && cat !== undefined) {
      const g = await gate(session, rec.record.dir, cat, true).catch(() => undefined);
      if (g !== undefined && g.ok) state = g.state;
    }
    const qr = readQState(session);
    if (!qr.ok) return { t: "member.facts", session, key, ok: false, code: "failed" }; // [lc94-r10fix P2-4]
    const f = factsOf(session, tree, m, state, qr.q);
    const owned = ownerQueued(qr.q, m.key);
    return { t: "member.facts", session, key, ok: true, facts: f.hash, status: f.status, openAssignments: f.openAssignments, queuedBriefs: f.queuedBriefs, waitsFor: f.waitsFor, handoffs: f.handoffs, ...(owned > 0 ? { ownerBriefs: owned } : {}) };
  };

  // [lc94-r10fix P2-8/N6] the session path was claimed BEFORE the script closed the pane; never re-read it here
  const formerOf = (m: Member, claimedSf: string | undefined): FormerMember => {
    let sf = m.sessionFile;
    if (sf === undefined || !isPiSessionFile(home, sf)) sf = isPiSessionFile(home, claimedSf) ? claimedSf : undefined;
    return {
      key: m.key, name: m.name, avatar: m.avatar, role: m.role,
      ...(m.joinedAt !== undefined ? { joinedAt: m.joinedAt } : {}),
      leftAt: now(),
      ...(sf !== undefined ? { sessionFile: sf } : {}),
    };
  };
  const promoteFormer = (session: string, dir: string, key: string, claimedSf: string | undefined): boolean => {
    const res = updateRecord(session, dir, (cur) => {
      const m = cur.members.find((x) => x.key === key);
      if (m === undefined) return cur;
      const former = cur.former.some((f) => f.key === key) ? cur.former : [...cur.former, formerOf(m, claimedSf)].slice(-FORMER_MAX);
      const history = [...cur.history, { at: now(), kind: "left" as const, key }].slice(-HISTORY_MAX);
      return {
        ...cur,
        members: cur.members.filter((x) => x.key !== key),
        order: cur.order.filter((k) => k !== key),
        former, history,
      };
    });
    if (!res.ok) return false;
    try { d.store.deleteText(session, key); } catch { /* best effort: the former conversation stays on disk */ }
    if (res.changed) notify(session);
    return res.ok;
  };
  const cancelModelFor = async (session: string, pane: string | undefined, fp: string): Promise<void> => {
    if (pane === undefined || d.modelLink?.cancelPane === undefined) return;
    try { await d.modelLink.cancelPane(session, pane, fp); } catch { /* best effort, never blocks removal */ }
  };
  const targetWorkerOk = (rec: TeamRecord, copyOfKey: string, moveTo: string): boolean => {
    if (moveTo === copyOfKey || !isValidMemberKey(moveTo)) return false;
    const m = rec.members.find((x) => x.key === moveTo);
    if (m === undefined || m.state !== "active" || m.foreign === true || m.access !== "write") return false;
    return rec.former.every((f) => f.key !== moveTo);
  };
  // [lc98-x3] an owner entry carries proof in the work log that a copy would not have: the owner moves it
  const ownerQueued = (q: QueueState, worker: string): number => openEntries(q, worker).filter((e) => e.owner === true).length;
  const moveEntries = (session: string, from: string, to: string, q: QueueState): { ok: true; moved: string[] } | { ok: false; code?: "open_work" } => {
    if (d.queueDir === undefined) return { ok: false };
    const dir = d.queueDir;
    if (ensureQueueDir(dir, uid) !== "ok") return { ok: false };
    const open = openEntries(q, from);
    if (open.length === 0) return { ok: true, moved: [] };
    if (ownerQueued(q, from) > 0) return { ok: false, code: "open_work" };
    const used = new Set<string>([...q.entries.map((e) => e.id), ...q.assigns.map((a) => a.id)]);
    const moved: string[] = [];
    for (const e of open) {
      let nid = createHash("sha256").update(`move:${session}:${e.id}:${now()}`).digest("hex").slice(0, 8);
      for (let i = 1; used.has(nid); i++) nid = createHash("sha256").update(`move:${session}:${e.id}:${now()}:${i}`).digest("hex").slice(0, 8);
      used.add(nid);
      // [lc94-r10fix P2-6] keep the assignment metadata from the assign bound to this entry
      const a = q.assigns.find((x) => x.entryId === e.id && x.worker === from && !isClosed(x) && !x.dropped);
      const m = a ?? e;
      const review = m.review === to ? undefined : m.review; // nobody reviews their own work
      const movedEv: QueueEvent = {
        t: "add", id: nid, worker: to, brief: e.brief, task: e.task, dir: e.dir, by: e.by, ts: e.ts,
        ...(a !== undefined ? { title: a.title, kind: a.kind, replaces: e.id, ...(a.dependsOn.length > 0 ? { dependsOn: [...a.dependsOn] } : {}) } : {}),
        ...(a?.summary !== undefined ? { summary: a.summary } : {}),
        ...(a?.mission !== undefined ? { mission: a.mission } : {}),
        // [lc98-x3] the rules of the work travel with it (only a titled line may carry them)
        ...(a !== undefined ? {
          ...(m.parent !== undefined ? { parent: m.parent } : {}), ...(m.revises !== undefined ? { revises: m.revises } : {}),
          ...(m.pri !== undefined ? { pri: m.pri } : {}), ...(m.now === true ? { now: true as const } : {}),
          ...(m.approval === true ? { approval: true as const } : {}), ...(review !== undefined ? { review } : {}),
        } : {}),
      };
      if (appendQueue(dir, session, movedEv) !== "ok") return { ok: false };
      if (appendQueue(dir, session, { t: "drop", id: e.id }) !== "ok") return { ok: false };
      moved.push(e.task || e.brief);
    }
    return { ok: true, moved };
  };

  const remove = async (input: MemberRemoveInput): Promise<MemberResultBody> => {
    const { session, instance, op, key, facts, mode, moveTo } = input ?? ({} as MemberRemoveInput);
    if (!isSessionName(session) || typeof op !== "string" || !OP_RE.test(op) || typeof instance !== "string" || instance.length === 0 || instance.length > 128
      || (key !== "lead" && !isValidMemberKey(key)) || typeof facts !== "string" || !/^[0-9a-f]{64}$/.test(facts) || (mode !== "now" && mode !== "when_free")
      || (moveTo !== undefined && (mode !== "now" || !isValidMemberKey(moveTo)))) { // [lc94-r10fix P2-9]
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    if (key === "lead") return resultOf(op, { ok: false, code: "lead" });
    const hash = hashParts(["remove", key, facts, mode, moveTo ?? null]);
    return startMemberOp("member.remove", session, op, hash, "member_remove", async ({ setKey, finish }) => {
      setKey(key);
      const t = await resolveTeam(session, instance);
      if (!t.ok) { finish({ ok: false, key, code: t.code }); return; }
      const idx = t.ctx.rec.members.findIndex((m) => m.key === key);
      if (idx < 0) { finish({ ok: false, key, code: "gone" }); return; }
      const m = t.ctx.rec.members[idx]!;
      if (m.foreign === true) { finish({ ok: false, key, code: "failed" }); return; } // [r9 P1-1 B27]
      if (moveTo !== undefined && !targetWorkerOk(t.ctx.rec, key, moveTo)) { finish({ ok: false, key, code: "failed" }); return; }
      const qr = readQState(session);
      if (!qr.ok) { finish({ ok: false, key, code: "failed" }); return; } // [lc94-r10fix P2-4]
      const q = qr.q;
      const f = factsOf(session, currentTree(session) ?? t.ctx.tree, m, t.ctx.state, q);
      if (f.hash !== facts) { finish({ ok: false, key, code: "changed" }); return; }
      if (!takeRate()) { finish({ ok: false, key, code: "rate" }); return; }
      const openAssigns = openAssignTasks(q, key);
      const queued = openEntries(q, key);
      if (moveTo !== undefined && ownerQueued(q, key) > 0) { finish({ ok: false, key, code: "open_work" }); return; }
      if (mode === "now") {
        if (m.state !== "joining") {
          if (f.status === "working" || f.status === "blocked") { finish({ ok: false, key, code: "working" }); return; }
          if (f.status === "unknown") { finish({ ok: false, key, code: "failed" }); return; }
          if (f.status === "gone") {
            // [lc94-p13] offline member: positive evidence no pi runs, so open started work stays recorded under the former key;
            // a queued brief still needs moveTo (or to be dropped) before removal.
            if (queued.length > 0 && moveTo === undefined) { finish({ ok: false, key, code: "open_work" }); return; }
          } else {
            if (f.status !== "idle" && f.status !== "done") { finish({ ok: false, key, code: "failed" }); return; }
            if (openAssigns.length > 0) { finish({ ok: false, key, code: "open_work" }); return; }
            const allQueuedMoved = queued.length === 0 || moveTo !== undefined;
            if (!allQueuedMoved) { finish({ ok: false, key, code: "open_work" }); return; }
          }
        }
        if (queued.length > 0 && moveTo === undefined) { finish({ ok: false, key, code: "open_work" }); return; }
        const pane = m.pane ?? t.ctx.state.roles[key]?.pane;
        // [lc94-r10fix P2-8] read the conversation path before the script closes the pane
        const claimedSf = pane !== undefined ? safeSessionFile(session, pane, (currentTree(session) ?? t.ctx.tree).instance) : undefined;
        pauseRemoval(session, key, pane);
        try {
          await cancelModelFor(session, pane, input.fp ?? "");
          const rr = await runRemoveScript(session, t.ctx.rec.dir, t.ctx.rec.prefix, key);
          if (rr === undefined || rr.timedOut || rr.aborted || rr.code !== 0) {
            finish({ ok: false, key, code: removeFailureCode(rr) });
            return;
          }
          // [lc94-r10fix P2-6] move the briefs only after the script succeeded (fresh queue read)
          const qPost = readQState(session);
          if (!qPost.ok) { finish({ ok: false, key, code: "failed" }); return; }
          if (openEntries(qPost.q, key).length > 0) {
            if (moveTo === undefined) { finish({ ok: false, key, code: "open_work" }); return; }
            const mv = moveEntries(session, key, moveTo, qPost.q);
            if (!mv.ok) { finish({ ok: false, key, code: mv.code ?? "failed" }); return; }
          }
          if (m.state === "joining") { try { d.store.deleteText(session, key); } catch { /* best effort */ } }
          if (!promoteFormer(session, t.ctx.rec.dir, key, claimedSf)) { finish({ ok: false, key, code: "failed" }); return; }
          ownerSettleReset(session, key); // [lc94-r12fix S4] owner removed successfully: clear the stop/backoff
          finish({ ok: true, key });
        } finally {
          unpauseRemoval(session, key, pane);
        }
        return;
      }
      // when_free: state leaving, new assign/add refused by the record; settleLeaving finishes it when idle FREE_IDLE_MS
      if (m.state === "leaving") { ownerSettleReset(session, key); finish({ ok: true, key }); return; }
      const up = updateRecord(session, t.ctx.rec.dir, (cur) => {
        const i = cur.members.findIndex((x) => x.key === key);
        if (i < 0) return undefined;
        if (cur.members[i]!.state === "leaving") return cur;
        const members = cur.members.slice();
        members[i] = { ...members[i]!, state: "leaving" };
        const history = [...cur.history, { at: now(), kind: "leaving" as const, key }].slice(-HISTORY_MAX);
        return { ...cur, members, history };
      });
      if (!up.ok) { finish({ ok: false, key, code: up.code }); return; }
      ownerSettleReset(session, key); // [lc94-r12fix S4] a successful when_free request clears the stop/backoff
      if (up.changed) notify(session);
      finish({ ok: true, key });
    });
  };

  const keep = async (input: MemberKeepInput): Promise<MemberResultBody> => {
    const { session, op, key } = input ?? ({} as MemberKeepInput);
    if (!isSessionName(session) || typeof op !== "string" || !OP_RE.test(op) || (key !== "lead" && !isValidMemberKey(key))) {
      return resultOf(typeof op === "string" ? op : "", { ok: false, code: "failed" });
    }
    if (key === "lead") return resultOf(op, { ok: false, code: "lead" });
    return startMemberOp("member.keep", session, op, hashParts(["keep", key]), "member_keep", async ({ setKey, finish }) => {
      setKey(key);
      const rec = d.store.read(session);
      if (!rec.ok) { finish({ ok: false, key, code: "failed" }); return; }
      const m = rec.record.members.find((x) => x.key === key);
      if (m === undefined) { finish({ ok: false, key, code: "gone" }); return; }
      if (m.foreign === true) { finish({ ok: false, key, code: "failed" }); return; }
      if (m.state !== "leaving") { finish({ ok: false, key, code: "failed" }); return; }
      if (!takeRate()) { finish({ ok: false, key, code: "rate" }); return; }
      const up = updateRecord(session, rec.record.dir, (cur) => {
        const i = cur.members.findIndex((x) => x.key === key);
        if (i < 0) return undefined;
        if (cur.members[i]!.state !== "leaving") return cur;
        const members = cur.members.slice();
        members[i] = { ...members[i]!, state: "active" };
        return { ...cur, members };
      });
      if (!up.ok) { finish({ ok: false, key, code: up.code }); return; }
      ownerSettleReset(session, key); // [lc94-r12fix S4] keep cancels the stop
      if (up.changed) notify(session);
      finish({ ok: true, key });
    });
  };

  const leavingSeen = new Map<string, number>();
  const settleRuns = new Set<string>();
  const SETTLE_BACKOFF_MS = [60_000, 120_000, 300_000] as const;
  const recordSettleResult = (session: string, key: string, result: string): void => {
    const bkKey = `${session}\u0000${key}`;
    const prev = leavingBackoff.get(bkKey);
    // [lc94-r10fix P2-7] audit only a changed result, and back off 1, 2, 5 minutes after a failure
    if (prev === undefined || prev.last !== result) auditOp("member_remove", session, key, result);
    if (result === "ok") { leavingBackoff.delete(bkKey); return; }
    const tries = prev?.tries ?? 0;
    const delay = SETTLE_BACKOFF_MS[Math.min(tries, SETTLE_BACKOFF_MS.length - 1)]!;
    leavingBackoff.set(bkKey, { nextAt: now() + delay, last: result, tries: tries + 1 });
  };
  const settleLeaving = async (session: string): Promise<void> => {
    if (!isSessionName(session) || active !== undefined || settleRuns.has(session)) return;
    settleRuns.add(session);
    try {
      const r = d.store.read(session);
      if (!r.ok) return;
      const leaving = r.record.members.filter((m) => m.state === "leaving" && m.foreign !== true);
      for (const k of [...leavingBackoff.keys()]) {
        if (!k.startsWith(`${session}\u0000`)) continue;
        const key = k.slice(session.length + 1);
        if (!leaving.some((m) => m.key === key)) leavingBackoff.delete(k);
      }
      for (const k of [...leavingStopped]) {
        if (!k.startsWith(`${session}\u0000`)) continue;
        const key = k.slice(session.length + 1);
        if (!leaving.some((m) => m.key === key)) leavingStopped.delete(k);
      }
      // [af2] idle clocks of members no longer leaving, and of sessions that are gone
      const listed = new Set(d.hub.sessions().map((s) => s.name));
      for (const k of [...leavingSeen.keys()]) {
        const [s, key] = k.split("\u0000") as [string, string];
        if (s === session ? !leaving.some((m) => m.key === key) : !listed.has(s)) leavingSeen.delete(k);
      }
      const runnable = leaving.filter((m) => !leavingStopped.has(`${session}\u0000${m.key}`));
      if (runnable.length === 0) return;
      // [lc94-r10fix N1] no catalogue / no trusted gate = no settle at all
      const cat = await d.catalog().catch(() => null);
      if (cat === null || cat === undefined) return;
      for (const m0 of runnable) {
        if (active !== undefined) return;
        const bkKey = `${session}\u0000${m0.key}`;
        const bk = leavingBackoff.get(bkKey);
        if (bk !== undefined && now() < bk.nextAt) continue;
        // [lc94-r11fix P2] cheap checks before the mutex: a member still working or with open work skips it
        {
          const cheapRec = d.store.read(session);
          const cheapM = cheapRec.ok ? cheapRec.record.members.find((x) => x.key === m0.key) : undefined;
          const cheapTree = settleTree(session);
          const cheapState = cheapRec.ok ? readTeam(cheapRec.record.dir, session, { uid }) : undefined;
          const cheapQ = readQState(session);
          if (cheapM === undefined || cheapM.state !== "leaving" || cheapM.foreign === true || cheapTree === undefined
            || cheapState === undefined || !cheapState.ok || !cheapQ.ok) continue;
          const cp = paneOfMember(session, cheapTree, cheapM, cheapState);
          const cGone = cp.pane !== undefined && !cp.mismatch && (cp.p === undefined || cp.p.agent !== "pi");
          if (!cGone && (cp.pane === undefined || cp.mismatch || !cp.matched || cp.p === undefined || (cp.p.status !== "idle" && cp.p.status !== "done"))) continue;
          if (!cGone && openAssignTasks(cheapQ.q, cheapM.key).length > 0) continue;
          if (openEntries(cheapQ.q, cheapM.key).length > 0) continue;
        }
        try {
          await runUnderMutex(session, async () => {
            // [lc94-r10fix P1-2] everything authoritative is re-read inside the mutex, right before the script
            const rec1 = d.store.read(session);
            if (!rec1.ok) return;
            const m1 = rec1.record.members.find((x) => x.key === m0.key);
            if (m1 === undefined || m1.state !== "leaving" || m1.foreign === true) return;
            const tree1 = settleTree(session);
            if (tree1 === undefined) return;
            const g = await gate(session, rec1.record.dir, cat, true).catch(() => undefined);
            if (g === undefined || !g.ok || g.state === undefined) return; // [lc94-r10fix N1]
            const state = g.state;
            const rec2 = d.store.read(session);
            if (!rec2.ok) return;
            const m = rec2.record.members.find((x) => x.key === m0.key);
            if (m === undefined || m.state !== "leaving" || m.foreign === true) return; // Cancel removal won
            const tree = settleTree(session);
            if (tree === undefined) return;
            if (active !== undefined) return;
            const qr = readQState(session);
            if (!qr.ok) return; // [lc94-r10fix P2-4] unreadable queue: skip
            const q = qr.q;
            const { pane, p, matched, mismatch } = paneOfMember(session, tree, m, state);
            // [lc94-r10fix N5] gone needs a known pane id without a record/state disagreement
            const gone = pane !== undefined && !mismatch && (p === undefined || p.agent !== "pi");
            if (!gone && (pane === undefined || mismatch || !matched || p === undefined || (p.status !== "idle" && p.status !== "done"))) return;
            if (!gone && openAssignTasks(q, m.key).length > 0) return; // [lc94-r10fix P1-1] sent undone briefs count
            if (openEntries(q, m.key).length > 0) return;
            if (!gone) {
              const key = `${session}\u0000${m.key}\u0000${pane}\u0000${p!.gen ?? ""}\u0000${p!.status}`;
              if (!leavingSeen.has(key)) leavingSeen.set(key, now());
              const idleSince = p!.since ?? leavingSeen.get(key)!;
              if (now() - idleSince < FREE_IDLE_MS) return;
            }
            const claimedSf = pane !== undefined ? safeSessionFile(session, pane, tree.instance) : undefined;
            pauseRemoval(session, m.key, pane);
            try {
              await cancelModelFor(session, pane, "");
              const rr = await runRemoveScript(session, rec2.record.dir, rec2.record.prefix, m.key);
              if (rr === undefined || rr.timedOut || rr.aborted || rr.code !== 0) {
                recordSettleResult(session, m.key, removeFailureCode(rr));
                // [lc94-r12fix S4] without pi one script refusal is final until the owner acts or a restart
                // [lc94-r13fix T2] except exit 75: another team command held the lock, nothing was typed
                if (gone && rr?.code !== 75) leavingStopped.add(`${session}\u0000${m.key}`);
                return;
              }
              if (promoteFormer(session, rec2.record.dir, m.key, claimedSf)) recordSettleResult(session, m.key, "ok");
              else recordSettleResult(session, m.key, "failed");
            } finally {
              unpauseRemoval(session, m.key, pane);
            }
          });
        } catch { /* busy: retry on the next queue tick */ }
      }
    } finally {
      settleRuns.delete(session);
    }
  };

  // [lc94-r6fix] F2: decided only from the tree of a running session (the hub keeps a stale tree after a loss).
  const settleTree = (session: string): SessionTree | undefined =>
    sessionSummary(session)?.state === "running" ? currentTree(session) : undefined;

  const settleSession = async (session: string, tree: SessionTree): Promise<void> => {
    const r = d.store.read(session);
    if (!r.ok) return;
    const joining = r.record.members.filter((m) => m.state === "joining");
    if (joining.length === 0) return;
    // [lc94-r6fix2] an --init cut off before the script wrote state.json: nothing was started, and the record would
    // refuse every later add. Moved aside, not deleted: it holds the role text the owner typed.
    if (joining.length === r.record.members.length && !hasState(r.record.dir)) {
      if (moveSessionDirAside({ dir: teamsDir, session, uid, now }).ok) notify(session);
      return;
    }
    const decisions = new Map<string, "active" | "dead">();
    const dead: Member[] = [];
    const found = new Map<string, { pane: string; tab: string }>(); // pane-less members located through state.json
    for (const m of joining) {
      const p = m.pane !== undefined ? tree.panes[m.pane] : undefined;
      if (p !== undefined && p.agent === "pi" && p.agentName === m.key) decisions.set(m.key, "active");
      else dead.push(m);
    }
    // the same trust gate as an add, before any script; an entry is dropped only when member-remove exits 0
    if (dead.length > 0 && scriptPath() !== undefined && !isContainer(session)) {
      const cat = await d.catalog().catch(() => null);
      const g = cat === null ? undefined : await gate(session, r.record.dir, cat, true).catch(() => undefined);
      if (g !== undefined && g.ok && g.state !== undefined) {
        for (const m of dead) {
          // [lc94-r6fix2] a restart during member-add leaves no pane in the record; state.json has it
          const pane = m.pane === undefined ? g.state.roles[m.key]?.pane : undefined;
          const p = pane === undefined ? undefined : tree.panes[pane];
          if (p !== undefined && p.agent === "pi" && p.agentName === m.key) {
            decisions.set(m.key, "active");
            found.set(m.key, { pane: p.paneId, tab: p.tabId });
            continue;
          }
          if (!(await removeViaScript(session, r.record.dir, r.record.prefix, m.key))) continue;
          decisions.set(m.key, "dead");
          if (m.prompt.from === "own") { try { d.store.deleteText(session, m.key); } catch { /* best effort */ } }
        }
      }
    }
    const res = updateRecord(session, r.record.dir, (cur) => {
      let changed = false;
      const joinedKeys: string[] = [];
      const members: Member[] = [];
      for (const m of cur.members) {
        const dec = m.state === "joining" ? decisions.get(m.key) : undefined;
        if (dec === "dead") { changed = true; continue; }
        if (dec === "active") { changed = true; joinedKeys.push(m.key); members.push({ ...m, ...found.get(m.key), state: "active" }); continue; }
        members.push(m);
      }
      const order = cur.order.filter((k) => decisions.get(k) !== "dead");
      if (order.length !== cur.order.length) changed = true;
      if (!changed) return cur;
      const history = [...cur.history];
      for (const k of joinedKeys) {
        const dup = history.some((h) => h.kind === "joined" && h.key === k && h.at >= now() - 1);
        if (!dup) history.push({ at: now(), kind: "joined", key: k });
      }
      return { ...cur, members, order, history: history.slice(-HISTORY_MAX) };
    });
    if (res.ok && res.changed) {
      lastManageable.set(session, true);
      notify(session);
    }
  };

  /** No usable tree (or an operation is running): settle on the first tree of the session that allows it. */
  const waitForTree = (session: string): void => {
    if (settlePending.has(session) || d.hub.onTree === undefined) return;
    settlePending.add(session);
    const off = d.hub.onTree(session, () => {
      const tree = settleTree(session);
      if (tree === undefined || active !== undefined) return;
      settlePending.delete(session);
      off();
      void runUnderMutex(session, async () => { await settleSession(session, tree); }).catch(() => {
        if (active === undefined) waitForTree(session); // [r9 P2-2] busy again: next tree
      });
    });
  };

  const settleJoining = async (): Promise<void> => {
    let names: string[] = [];
    try {
      const st = lstatSync(teamsDir);
      if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o077) !== 0 || realpathSync(teamsDir) !== teamsDir) return;
      names = readdirSync(teamsDir).slice(0, 4096).filter((n) => isSessionName(n) && !/\.old-\d+(?:-\d+)?$/.test(n));
    } catch { return; }
    for (const session of names) {
      let rec;
      try { rec = d.store.read(session); } catch { continue; }
      if (!rec.ok || !rec.record.members.some((m) => m.state === "joining")) continue;
      const tree = settleTree(session);
      if (tree !== undefined && active === undefined) {
        try { await runUnderMutex(session, async () => { await settleSession(session, tree); }); }
        catch { waitForTree(session); } // [r9 P2-2] busy = wait for the next tree
      } else waitForTree(session);
    }
  };

  return { getState, subscribe, add, edit, text, check, remove, keep, paused, formerPath, settleLeaving, activate, restart, order, settleJoining, notifyChange: notify };
}
