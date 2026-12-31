// w114e39fb-b10: the one place that turns Relay's own parts into the agent API's dependencies.
// main.ts and wiring.test.ts both build the runtime from this, so a part main leaves out shows in the test.
import type { CliSession } from "../herdr/cli.ts";
import type { Hub } from "../hub.ts";
import { workDir, type WorkStore } from "../workstore.ts";
import type { MemberStore } from "../memberstore.ts";
import type { WorkService, WorkServiceDeps } from "../workservice.ts";
import { loadTokenHash, tokenHashFingerprint, verifyToken } from "../auth.ts";
import { wireGuardReaderFromSys, type AgentRuntime, type RuntimeDeps } from "./runtime.ts";
import type { WireGuardReader } from "./listener.ts";

export interface AgentHost {
  /** The login token and `integrations.json` live here. */
  readonly configDir: string;
  readonly dataDir: string;
  readonly home: string;
  readonly uid: number;
  // ---- the outside world
  readonly loadHostSessions: () => Promise<readonly CliSession[]>;
  readonly hub: Pick<Hub, "tree" | "prompt"> & { sessions(): readonly { readonly name: string; readonly state: string }[] };
  readonly pausedSessions: RuntimeDeps["pausedSessions"];
  readonly defaultPort?: number;
  readonly proxyHost?: string;
  readonly isWireGuard?: WireGuardReader;
  // ---- Relay's own parts
  readonly hideSessions: readonly string[];
  readonly isContainer: RuntimeDeps["isContainer"];
  readonly paused: RuntimeDeps["paused"];
  readonly promptLimiter: NonNullable<RuntimeDeps["promptLimiter"]>;
  readonly members: Pick<MemberStore, "read">;
  readonly work: WorkStore;
  readonly works: Pick<WorkService, "requestFacts" | "assigns" | "artifactLookup">;
  readonly onPending: NonNullable<RuntimeDeps["onPending"]>;
  readonly workAudit: NonNullable<RuntimeDeps["workAudit"]>;
  readonly log: NonNullable<RuntimeDeps["log"]>;
}

/** The agent API's hooks into the work service. The runtime is made after the service, so both ask late. */
export function agentWorkHooks(runtime: () => AgentRuntime | undefined): Pick<WorkServiceDeps, "extLabel" | "gate"> {
  return {
    extLabel: (id) => runtime()?.extLabel(id),
    // A29: no review of outside work without the agent API's yes (a reviewer named at approval)
    gate: { reviewAllowed: (session, requestId) => runtime()?.approval.gate.reviewAllowed(session, requestId) === true },
  };
}

export function agentRuntimeDeps(h: AgentHost): RuntimeDeps {
  let tokenHash: ReturnType<typeof loadTokenHash> | undefined;
  const tokenHashNow = (): typeof tokenHash => {
    if (tokenHash === undefined) { try { tokenHash = loadTokenHash(h.configDir); } catch { return undefined; } }
    return tokenHash;
  };
  const recordOf = (session: string) => {
    const r = h.members.read(session);
    return r.ok ? r.record : undefined;
  };
  return {
    configDir: h.configDir, dataDir: h.dataDir, home: h.home, uid: h.uid,
    ...(h.defaultPort !== undefined ? { defaultPort: h.defaultPort } : {}),
    loadHostSessions: h.loadHostSessions,
    tree: (name) => h.hub.tree(name),
    workFacts: (session, assignment) => h.works.requestFacts(session.name, assignment),
    results: {
      assigns: (session) => h.works.assigns(session),
      lookup: (session, a, rev, index) => h.works.artifactLookup(session, a, rev, index),
      workDir: workDir(h.home),
    },
    onPending: h.onPending,
    prompt: (session, pane, instance, gen, text, opts) => h.hub.prompt(session, pane, instance, gen, text, opts),
    pausedSessions: h.pausedSessions,
    paused: h.paused,
    promptLimiter: h.promptLimiter,
    workAudit: h.workAudit,
    projectDir: (name) => recordOf(name)?.dir,
    // [rev1 P1-2] a member of THIS project's record who can take work; the lead is the assignee
    reviewers: (session) => {
      const record = recordOf(session.name);
      if (record === undefined || record.dir !== session.dir) return undefined;
      return record.members.filter((m) => m.state === "active" && m.foreign !== true)
        .map((m) => ({ key: m.key, name: m.name, role: m.role }));
    },
    sessions: () => h.hub.sessions().map((s) => ({ name: s.name, state: s.state })),
    hideSessions: h.hideSessions,
    isContainer: h.isContainer,
    work: h.work,
    ...(h.proxyHost !== undefined ? { proxyHost: h.proxyHost } : {}),
    isWireGuard: h.isWireGuard ?? wireGuardReaderFromSys(),
    loginFp: () => { const t = tokenHashNow(); return t === undefined ? undefined : tokenHashFingerprint(t); },
    verifyLoginToken: (token) => { const t = tokenHashNow(); return t !== undefined && verifyToken(t, token); },
    log: h.log,
  };
}
