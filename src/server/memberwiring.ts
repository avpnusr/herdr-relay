// [lc94-p4b] Event-driven wiring of the team record: seed from state.json + the script catalogue,
// refresh pane/sessionFile from the hub tree while matchWorker/matchLead holds. No timer, no polling loop.
import { closeSync, constants as fsConst, fstatSync, lstatSync, openSync, readSync, realpathSync, rmSync } from "node:fs";
import { lstat as fsLstat } from "node:fs/promises";
import { matchLead, matchWorker } from "./workermatch.ts";
import { gateTeam } from "./teamtrust.ts";
import { TEAM_SCRIPT, type TrustFs } from "./teamtrust.ts";
import { runScript } from "./teamrun.ts";
import { teamEnv } from "./team.ts";
import { isSessionName, isPaneId } from "./ids.ts";
import type { Config } from "./config.ts";
import { isPiSessionFile, moveSessionDirAside, type MemberStore, type SeedCatalogRole, type SeedLivePane, type SeedTeamState } from "./memberstore.ts";
import type { SessionSummary, SessionTree, PaneNode } from "../shared/protocol.ts";
import type { TeamRecord } from "../shared/members.ts";
import type { Team } from "./queuefile.ts";

const MAX_ADOPT_TRIES = 3;
const ADOPT_DEADLINE_MS = 30_000;
const PI_NAME_TAIL_BYTES = 128 * 1024;
const PI_NAME_HEAD_BYTES = 64 * 1024;
const PI_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_CANDIDATE_DIRS = 32;

export interface MemberWiringHub {
  sessions(): SessionSummary[];
  tree(name: string): SessionTree | undefined;
  instanceOf?(name: string): string | undefined;
  agentSessionPath?(name: string, pane: string, instance: string): string | undefined;
  refresh?(): void;
  onList(fn: (s: SessionSummary[]) => void): () => void;
  onTree(name: string, fn: (t: SessionTree | { disconnected: true }) => void): () => void;
}

export interface MemberWiringDeps {
  hub: MemberWiringHub;
  store: MemberStore;
  teamsDir: string;
  cfg: Pick<Config, "teamSetupDir" | "sessionPath" | "herdrBin">;
  catalog: () => Promise<readonly SeedCatalogRole[] | null>;
  env?: NodeJS.ProcessEnv;
  uid?: number;
  home?: string;
  fs?: TrustFs;
  isContainer?: (name: string) => boolean;
  overlaps?: (dir: string) => boolean;
  audit?: { log(event: string, fields: Record<string, string | number>): void };
  /** [lc94-p5a] called after this wiring writes a record (seed/refresh), so members.state can be pushed. */
  onChange?: (session: string) => void;
  runAdopt?: (o: { session: string; dir: string; deadlineMs: number }) => Promise<{ code: number | null; timedOut?: boolean }>;
}

export interface MemberWiring {
  start(): () => void;
  teamStarting(name: string): void;
  teamStarted(name: string): void;
  sessionCreating(name: string): void;
  sessionDeleted(name: string): void;
}

const safeStr = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\0");

const readPiece = (fd: number, start: number, len: number): string => {
  const buf = Buffer.alloc(len);
  let off = 0;
  while (off < buf.length) {
    const n = readSync(fd, buf, off, buf.length - off, start + off);
    if (n <= 0) break;
    off += n;
  }
  return buf.toString("utf8", 0, off);
};

const scanSessionInfo = (text: string): { found: boolean; name?: string } => {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"session_info"')) continue;
    let v: unknown;
    try { v = JSON.parse(line); } catch { continue; }
    if (typeof v !== "object" || v === null || Array.isArray(v)) continue;
    const o = v as Record<string, unknown>;
    if (o.type !== "session_info") continue;
    if (typeof o.name !== "string") return { found: true };
    const name = o.name.trim();
    return name !== "" && PI_NAME_RE.test(name) ? { found: true, name } : { found: true };
  }
  return { found: false };
};

// R1: pi writes session_info near the TOP; a long conversation's tail has none.
const piNameOf = (path: string, uid: number): string | undefined => {
  if (!safeStr(path, 4096) || path[0] !== "/") return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(path, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== uid) return undefined;
    const tailStart = Math.max(0, st.size - PI_NAME_TAIL_BYTES);
    let text = readPiece(fd, tailStart, st.size - tailStart);
    if (tailStart > 0) {
      const nl = text.indexOf("\n");
      if (nl < 0) text = "";
      else text = text.slice(nl + 1);
    }
    const tail = scanSessionInfo(text);
    if (tail.found) return tail.name;
    if (tailStart === 0) return undefined;
    const headLen = Math.min(PI_NAME_HEAD_BYTES, st.size);
    let head = readPiece(fd, 0, headLen);
    if (headLen < st.size) {
      const nl = head.lastIndexOf("\n");
      if (nl < 0) return undefined;
      head = head.slice(0, nl + 1);
    }
    return scanSessionInfo(head).name;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* never fatal */ } }
  }
};

const candidateDirs = (tree: SessionTree): string[] => {
  const out: string[] = [];
  const add = (cwd: unknown): void => {
    if (typeof cwd !== "string" || cwd.length === 0 || cwd.length > 1024 || cwd[0] !== "/" || cwd.includes("\0")) return;
    if (!out.includes(cwd)) out.push(cwd);
  };
  // the root pane first: the script's lead pane (tab layout, then pane list, then the remaining panes)
  for (const w of tree.workspaces) for (const t of w.tabs) for (const r of t.layout?.panes ?? []) add(tree.panes[r.paneId]?.cwd);
  for (const w of tree.workspaces) for (const t of w.tabs) for (const id of t.paneIds) add(tree.panes[id]?.cwd);
  for (const p of Object.values(tree.panes)) add(p.cwd);
  return out.slice(0, MAX_CANDIDATE_DIRS);
};

type FoundGate = { ok: true; real: string; state: Team } | { ok: false; attempted: boolean };

/** [lc94-r5fixb] R2/R3: recorded lead/role pane present as pi (role: right name) with a different terminal gen. */
const mismatches = (state: Team, tree: SessionTree, leadSfKnown: boolean): string => {
  const out: string[] = [];
  const lm = matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal });
  // [lc94-p5b E] the lead's part carries whether its session file is known yet: learning it
  // changes the signature, so the three tries are not spent before the file appears.
  if (lm.p !== undefined && lm.p.agent === "pi" && !lm.matches) out.push(`${state.leadPane}|${lm.p.gen ?? ""}|${leadSfKnown ? "1" : "0"}`);
  for (const [key, sr] of Object.entries(state.roles)) {
    const wm = matchWorker(tree, sr, key);
    if (wm.p !== undefined && wm.p.agent === "pi" && wm.p.agentName === key && !wm.matches) out.push(`${sr.pane}|${wm.p.gen ?? ""}`);
  }
  return [...new Set(out)].sort().join(",");
};

export function createMemberWiring(d: MemberWiringDeps): MemberWiring {
  const env = d.env ?? process.env;
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const home = d.home ?? env.HOME;
  const pathDirs = (d.cfg.sessionPath ?? "").split(":").filter((x) => x !== "");
  const teamsDir = d.teamsDir.length > 1 ? d.teamsDir.replace(/\/+$/, "") : d.teamsDir;

  const changed = (session: string): void => { try { d.onChange?.(session); } catch { /* never throw out of the wiring */ } };
  const pending = new Set<string>();
  const adoptState = new Map<string, { sig: string; tries: number }>();
  const skipping = new Set<string>();
  const lastAudit = new Map<string, string>();
  let busy = false;
  let stopped = false;
  let unsubs: Array<() => void> = [];
  const treeUnsubs = new Map<string, () => void>();

  // R6: one audit line per session and changed reason; fixed words only.
  const audit = (session: string, reason: string): void => {
    if (lastAudit.get(session) === reason) return;
    lastAudit.set(session, reason);
    try { d.audit?.log("member_wiring", { session, reason }); } catch { /* never throw out of the wiring */ }
  };

  const isHostRunning = (name: string): boolean => {
    if (d.isContainer?.(name) === true) return false;
    const sum = d.hub.sessions().find((s) => s.name === name);
    return sum !== undefined && sum.state === "running";
  };

  // S-P2-5: right before seed/refresh, the host is running, the instance is the same and the tree is fresh.
  const stillLive = (session: string, instance: string): SessionTree | undefined => {
    if (stopped || !isHostRunning(session)) return undefined;
    const fresh = d.hub.tree(session);
    if (fresh === undefined || fresh.instance !== instance) return undefined;
    if (d.hub.instanceOf !== undefined && d.hub.instanceOf(session) !== instance) return undefined;
    return fresh;
  };

  // S-P2-2: lexical check before any open/use; piNameOf only opens a validated path.
  const sessionFileOf = (session: string, paneId: string, instance: string, p: PaneNode | undefined): string | undefined => {
    if (p?.agent !== "pi") return undefined;
    let sf: string | undefined;
    try { sf = d.hub.agentSessionPath?.(session, paneId, instance); } catch { sf = undefined; }
    return isPiSessionFile(home, sf) ? sf : undefined;
  };

  const statePresent = async (dir: string): Promise<boolean> => {
    try {
      await fsLstat(`${dir}/.herdr-team/state.json`);
      return true;
    } catch {
      return false;
    }
  };

  const findGated = async (session: string, tree: SessionTree, catalog: readonly SeedCatalogRole[]): Promise<FoundGate> => {
    let attempted = false;
    for (const dir of candidateDirs(tree)) {
      if (!(await statePresent(dir))) continue; // R5: skip a cwd without state before the trust walk
      attempted = true;
      const g = await gateTeam({
        host: true, dir: d.cfg.teamSetupDir!, projectDir: dir, pathDirs, uid, session, teamsDir,
        ...(home !== undefined ? { home } : {}),
        ...(d.fs !== undefined ? { fs: d.fs } : {}),
        ...(d.overlaps !== undefined ? { overlaps: d.overlaps } : {}),
        catalog: catalog.map((c) => ({ key: c.key, persona: c.persona })),
        requireState: true,
      });
      if (g.ok && g.state !== undefined) return { ok: true, real: g.real, state: g.state };
    }
    return { ok: false, attempted };
  };

  const runAdopt = async (session: string, dir: string): Promise<{ code: number | null; timedOut?: boolean }> => {
    if (d.runAdopt !== undefined) return d.runAdopt({ session, dir, deadlineMs: ADOPT_DEADLINE_MS });
    const script = `${d.cfg.teamSetupDir}/${TEAM_SCRIPT}`;
    const r = runScript({
      script, args: ["adopt", "--session", session, "--dir", dir],
      env: teamEnv(env, d.cfg), deadlineMs: ADOPT_DEADLINE_MS,
    });
    const res = await r.result;
    return { code: res.code, timedOut: res.timedOut };
  };

  const factOf = (session: string, tree: SessionTree, paneId: string, p: PaneNode | undefined, matches: boolean, readPiName: boolean): SeedLivePane | undefined => {
    if (p === undefined) return undefined;
    const sessionFile = sessionFileOf(session, paneId, tree.instance, p);
    const piName = readPiName && sessionFile !== undefined ? piNameOf(sessionFile, uid) : undefined;
    return {
      pane: paneId,
      ...(p.agent !== undefined ? { agent: p.agent } : {}),
      ...(p.agentName !== undefined ? { name: p.agentName } : {}),
      ...(piName !== undefined ? { piName } : {}),
      ...(sessionFile !== undefined ? { sessionFile } : {}),
      ...(p.tabId !== undefined ? { tab: p.tabId } : {}),
      matches,
    };
  };

  const processSession = async (session: string): Promise<void> => {
    if (stopped || skipping.has(session) || !isSessionName(session) || !isHostRunning(session)) return;
    if (typeof d.cfg.teamSetupDir !== "string" || d.cfg.teamSetupDir === "") return;
    let tree = d.hub.tree(session);
    if (tree === undefined) return;
    const instance = tree.instance;
    const catalog = await d.catalog();
    if (catalog === null || catalog === undefined || stopped || skipping.has(session)) return;

    const first = await findGated(session, tree, catalog);
    if (!first.ok) {
      if (first.attempted) audit(session, "gate_refused");
      return;
    }
    let gate: { real: string; state: Team } = first;
    if (stopped || skipping.has(session)) return;

    const leadSfKnownOf = (st: Team, tr: SessionTree): boolean =>
      sessionFileOf(session, st.leadPane, tr.instance, tr.panes[st.leadPane]) !== undefined;
    // R2/R3: adopt when a recorded lead/role pane runs pi with a wrong terminal gen.
    const sig0 = mismatches(gate.state, tree, leadSfKnownOf(gate.state, tree));
    if (sig0 !== "") {
      let st = adoptState.get(session);
      if (st === undefined || st.sig !== sig0) {
        st = { sig: sig0, tries: 0 };
        adoptState.set(session, st);
      }
      if (st.tries < MAX_ADOPT_TRIES) {
        let r: { code: number | null; timedOut?: boolean };
        try { r = await runAdopt(session, gate.real); } catch { r = { code: null }; }
        const outcome = r.timedOut === true ? "adopt_timeout" : r.code === 75 ? "adopt_busy" : r.code === 0 ? "adopt_ok" : "adopt_failed";
        audit(session, outcome);
        if (r.timedOut !== true && r.code === 75) return; // busy: try later, not a counted try
        if (r.code === 0) {
          d.hub.refresh?.();
          const live = stillLive(session, instance);
          if (live === undefined) return;
          const again = await findGated(session, live, catalog);
          if (!again.ok) {
            if (again.attempted) audit(session, "gate_refused");
            return;
          }
          gate = again;
          tree = live;
        }
        const after = mismatches(gate.state, tree, leadSfKnownOf(gate.state, tree));
        if (after === "") adoptState.delete(session);
        else if (after === st.sig) st.tries += 1;
        else adoptState.set(session, { sig: after, tries: 0 });
      }
    }

    // S-P2-5: re-check right before seed (host running, same instance, fresh tree).
    if (stopped || skipping.has(session)) return;
    const seedTree = stillLive(session, instance);
    if (seedTree === undefined) return;
    tree = seedTree;
    const state = gate.state;
    const dir = gate.real;

    let existing: ReturnType<MemberStore["read"]>;
    try { existing = d.store.read(session, dir); } catch { existing = { ok: false, code: "corrupt" }; }
    if (!existing.ok && existing.code !== "missing") {
      audit(session, "seed_refused");
      return;
    }
    const seedPending = !existing.ok;
    let record: TeamRecord | undefined = existing.ok ? existing.record : undefined;

    const panes: SeedLivePane[] = [];
    const seenPanes = new Set<string>();
    const addPane = (paneId: string, p: PaneNode | undefined, matches: boolean): void => {
      if (!isPaneId(paneId) || seenPanes.has(paneId)) return;
      const fact = factOf(session, tree, paneId, p, matches, seedPending);
      if (fact !== undefined) { seenPanes.add(paneId); panes.push(fact); }
    };
    const lm = matchLead(tree, { pane: state.leadPane, terminal: state.leadTerminal });
    addPane(state.leadPane, lm.p ?? tree.panes[state.leadPane], lm.matches === true);
    for (const [key, sr] of Object.entries(state.roles)) {
      const wm = matchWorker(tree, { pane: sr.pane, terminal: sr.terminal }, key);
      addPane(sr.pane, wm.p ?? tree.panes[sr.pane], wm.matches === true && wm.p?.agentName === key);
    }

    const seedState: SeedTeamState = {
      prefix: state.prefix, leadPane: state.leadPane, leadTerminal: state.leadTerminal,
      variant: state.variant ?? "full", rename: state.rename ?? {},
      roles: Object.fromEntries(Object.entries(state.roles).map(([k, r]) => [k, { ...r }])),
    };
    const seeded = d.store.seed({
      session, dir, createdSession: state.createdSession === true, state: seedState,
      catalog: catalog.map((c) => ({ ...c })), live: { panes },
    });
    if (!seeded.ok) {
      audit(session, "seed_refused");
      return;
    }
    if (seeded.record !== undefined) record = seeded.record;
    if (record === undefined) {
      audit(session, "seed_refused");
      return;
    }
    if (seeded.seeded) changed(session);

    const refresh = (facts: { key: string; pane: string; p: PaneNode | undefined; holds: boolean }): void => {
      if (!facts.holds || record === undefined) return;
      const live = stillLive(session, instance);
      if (live === undefined) return;
      const p = live.panes[facts.pane] ?? facts.p;
      let sf: string | undefined;
      if (p?.agent === "pi") {
        const one = sessionFileOf(session, facts.pane, live.instance, p);
        if (one !== undefined) {
          // S-P2-3: a session file claimed by two panes goes to neither.
          let count = 0;
          for (const [pid, pp] of Object.entries(live.panes)) {
            if (sessionFileOf(session, pid, live.instance, pp) === one) count += 1;
          }
          if (count === 1) sf = one;
        }
      }
      const cur = facts.key === "lead" ? record.lead : record.members.find((m) => m.key === facts.key);
      if (cur === undefined) return;
      if (cur.pane === facts.pane && (sf === undefined || sf === cur.sessionFile)) return; // only on change
      const beforeRev = record.rev;
      const res = d.store.refresh(record, {
        key: facts.key, holds: true, pane: facts.pane,
        ...(sf !== undefined ? { sessionFile: sf } : {}),
      });
      if (res.ok) { record = res.record; if (res.record.rev !== beforeRev) changed(session); }
    };
    // S-P2-5: re-check right before refresh as well.
    const refreshTree = stillLive(session, instance);
    if (refreshTree === undefined) return;
    const lm2 = matchLead(refreshTree, { pane: state.leadPane, terminal: state.leadTerminal });
    refresh({ key: "lead", pane: state.leadPane, p: lm2.p ?? refreshTree.panes[state.leadPane], holds: lm2.matches === true });
    for (const m of record.members) {
      const sr = state.roles[m.key];
      if (sr === undefined) continue;
      const wm = matchWorker(refreshTree, { pane: sr.pane, terminal: sr.terminal }, m.key);
      refresh({ key: m.key, pane: sr.pane, p: wm.p ?? refreshTree.panes[sr.pane], holds: wm.matches === true && wm.p?.agentName === m.key });
    }
  };

  const drain = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      while (!stopped && pending.size > 0) {
        const session = pending.values().next().value as string;
        pending.delete(session);
        try { await processSession(session); } catch { /* never throw out of the wiring */ }
      }
    } finally {
      busy = false;
      if (!stopped && pending.size > 0) void drain();
    }
  };
  const ensureTreeSub = (name: string): void => {
    if (stopped || treeUnsubs.has(name) || !isSessionName(name)) return;
    const off = d.hub.onTree(name, (t) => { if (!("disconnected" in t)) schedule(name); });
    treeUnsubs.set(name, off);
  };
  const schedule = (name: string): void => {
    if (stopped || skipping.has(name) || !isSessionName(name)) return;
    pending.add(name);
    void drain();
  };

  return {
    start() {
      stopped = false;
      const offList = d.hub.onList((list) => {
        for (const s of list) if (s.state === "running") { ensureTreeSub(s.name); schedule(s.name); }
      });
      unsubs.push(offList);
      for (const s of d.hub.sessions()) if (s.state === "running") { ensureTreeSub(s.name); schedule(s.name); }
      return () => {
        stopped = true;
        pending.clear();
        for (const off of unsubs) { try { off(); } catch { /* already gone */ } }
        unsubs = [];
        for (const off of treeUnsubs.values()) { try { off(); } catch { /* already gone */ } }
        treeUnsubs.clear();
      };
    },
    teamStarting(name) {
      if (isSessionName(name)) skipping.add(name);
      pending.delete(name);
    },
    teamStarted(name) {
      skipping.delete(name);
      d.hub.refresh?.();
      schedule(name);
    },
    sessionCreating(name) {
      if (!isSessionName(name)) return;
      adoptState.delete(name);
      lastAudit.delete(name);
      skipping.delete(name);
      moveSessionDirAside({ dir: teamsDir, session: name, uid });
    },
    sessionDeleted(name) {
      if (!isSessionName(name)) return;
      adoptState.delete(name);
      lastAudit.delete(name);
      skipping.delete(name);
      pending.delete(name);
      try { treeUnsubs.get(name)?.(); } catch { /* already gone */ }
      treeUnsubs.delete(name);
      try {
        const rootSt = lstatSync(teamsDir);
        if (!rootSt.isDirectory() || rootSt.isSymbolicLink() || rootSt.uid !== uid || (rootSt.mode & 0o077) !== 0 || realpathSync(teamsDir) !== teamsDir) return;
        const dir = `${teamsDir}/${name}`;
        let st;
        try { st = lstatSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
        if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid || (st.mode & 0o077) !== 0) return;
        if (realpathSync(dir) !== dir) return;
        rmSync(dir, { recursive: true, force: true });
      } catch { /* nothing to remove or not trusted: leave it */ }
    },
  };
}
