// w114e39fb-b3: session identity, continuity and eligibility for the agent API
// (design 0, 6.2; A19, R23-R29). Real stat and clock are injected by the caller/tests.
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { SESSION_ID_RE } from "../../shared/agentapi.ts";
import type { SessionTree } from "../../shared/protocol.ts";
import type { CliSession } from "../herdr/cli.ts";
import { isSessionName } from "../ids.ts";
import { OTHER_PROJECT_RECORD, UNUSABLE_RECORD, queueCliInstalled, queueDir, readRecord, readTeam } from "../queuefile.ts";
import { matchLead } from "../workermatch.ts";
import type { AgentStore, AgentSession, IntegrationsFile } from "./store.ts";

export interface DirStatInfo {
  ino: bigint;
  birthNs: bigint;
  directory: boolean;
}
export type StatDir = (path: string) => DirStatInfo;
export type DirIdentityReason = "unreadable" | "no_birthtime";
export interface DirIdentity {
  ino: string;
  birthNs: string;
}
export type DirIdentityResult = { ok: true; value: DirIdentity } | { ok: false; reason: DirIdentityReason };

const isSafeInt = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export const fsStatDir: StatDir = (path: string): DirStatInfo => {
  const st = statSync(path, { bigint: true });
  return { ino: st.ino, birthNs: st.birthtimeNs, directory: st.isDirectory() };
};

/** Inode plus birth time in nanoseconds. Birth time 0 refuses (the filesystem cannot prove identity). */
export function dirIdentity(path: string, stat: StatDir = fsStatDir): DirIdentityResult {
  let info: DirStatInfo;
  try {
    info = stat(path);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (info === null || typeof info !== "object" || info.directory !== true) return { ok: false, reason: "unreadable" };
  if (typeof info.ino !== "bigint" || typeof info.birthNs !== "bigint") return { ok: false, reason: "unreadable" };
  if (info.ino <= 0n) return { ok: false, reason: "unreadable" };
  if (info.birthNs <= 0n) return { ok: false, reason: "no_birthtime" };
  return { ok: true, value: { ino: String(info.ino), birthNs: String(info.birthNs) } };
}

/** 128 random bits, 22 url-safe characters after ses_. */
export function newSessionId(): string {
  const id = `ses_${randomBytes(16).toString("base64url")}`;
  if (!SESSION_ID_RE.test(id)) throw new Error("identity: generated session id is malformed");
  return id;
}

export interface NewAgentSessionInput {
  name: string;
  projectDir: string;
  herdrDir: string;
  stat?: StatDir;
}
export type NewAgentSessionResult =
  | { ok: true; value: AgentSession }
  | { ok: false; reason: DirIdentityReason };

export function newAgentSession(input: NewAgentSessionInput): NewAgentSessionResult {
  const id = dirIdentity(input.herdrDir, input.stat);
  if (!id.ok) return id;
  return {
    ok: true,
    value: {
      sid: newSessionId(),
      name: input.name,
      dir: input.projectDir,
      ino: id.value.ino,
      birthNs: id.value.birthNs,
      endedAt: null,
    },
  };
}

export type EndStore = Pick<AgentStore, "integrations" | "restrictIntegrations">;

/** End a session id through restrictIntegrations (the one settings writer). Idempotent; first end wins. */
export function endSession(store: EndStore, sid: string, at: number): boolean {
  if (typeof sid !== "string" || !SESSION_ID_RE.test(sid) || !isSafeInt(at)) return false;
  let ints;
  try {
    ints = store.integrations();
  } catch {
    return false;
  }
  if (ints === undefined) return false;
  const cur = ints.sessions.find((s) => s.sid === sid);
  if (cur === undefined) return false;
  if (cur.endedAt !== null) return true;
  const next: IntegrationsFile = {
    ...ints,
    sessions: ints.sessions.map((s) => (s.sid === sid ? { ...s, endedAt: at } : { ...s })),
  };
  try {
    store.restrictIntegrations(next, ints.counter);
  } catch {
    /* fall through: report whether the in-memory state ended */
  }
  try {
    return store.integrations()?.sessions.find((s) => s.sid === sid)?.endedAt === at;
  } catch {
    return false;
  }
}

export type ContinuityResult = "same" | "not_ready" | "ended";
export interface ContinuityNowDeps {
  store: EndStore;
  home: string;
  stat?: StatDir;
  now: () => number;
  uid?: number;
}
export interface ContinuityDeps extends ContinuityNowDeps {
  /** MUST be the host's own `herdr session list`, NEVER the merged hub list: a container session with
   *  the same name has another folder and would end the host session id for good (design 1.2, b3-rev1 6). */
  list: () => readonly CliSession[] | Promise<readonly CliSession[]>;
}

/** [b3f] Synchronous continuity check for every synchronous gate: reads the store itself, no await.
 *  Unreadable or missing facts are not_ready and end nothing; a changed directory or project folder ends the id. */
export function continuityNow(sid: string, listed: readonly CliSession[], deps: ContinuityNowDeps): ContinuityResult {
  if (typeof sid !== "string" || !SESSION_ID_RE.test(sid)) return "not_ready";
  if (!Array.isArray(listed)) return "not_ready";
  let ints;
  try {
    ints = deps.store.integrations();
  } catch {
    return "not_ready";
  }
  if (ints === undefined) return "not_ready";
  const stored = ints.sessions.find((s) => s.sid === sid);
  if (stored === undefined) return "not_ready";
  if (stored.endedAt !== null) return "ended";
  if (typeof stored.name !== "string" || !isSessionName(stored.name)) return "not_ready";
  if (typeof stored.ino !== "string" || typeof stored.birthNs !== "string" || stored.birthNs === "0") return "not_ready";

  const found = listed.find((s) => s !== null && typeof s === "object" && (s as CliSession).name === stored.name);
  if (found === undefined || typeof found.directory !== "string" || found.directory.length === 0) return "not_ready";

  const id = dirIdentity(found.directory, deps.stat);
  if (!id.ok) return "not_ready";
  if (id.value.birthNs === "0") return "not_ready";

  const differs = id.value.ino !== stored.ino || id.value.birthNs !== stored.birthNs;
  if (differs) return endNow(deps, stored.sid);

  let rec;
  try {
    rec = readRecord(queueDir(deps.home), stored.name, stored.dir, deps.uid);
  } catch {
    return "not_ready";
  }
  if (rec === OTHER_PROJECT_RECORD) return endNow(deps, stored.sid);
  if (rec === null || rec === UNUSABLE_RECORD || typeof rec !== "object") return "not_ready";
  return "same";
}

/** Async wrapper: fetches the host list and calls continuityNow, which reads the store after the await. */
export async function checkContinuity(sid: string, deps: ContinuityDeps): Promise<ContinuityResult> {
  let listed: readonly CliSession[];
  try {
    listed = await deps.list();
  } catch {
    return "not_ready";
  }
  return continuityNow(sid, listed, deps);
}

function endNow(deps: ContinuityNowDeps, sid: string): ContinuityResult {
  let at: number;
  try {
    at = deps.now();
  } catch {
    return "not_ready";
  }
  if (!isSafeInt(at)) return "not_ready";
  return endSession(deps.store, sid, at) ? "ended" : "not_ready";
}

export type Eligibility = "ready" | "not_ready";
export interface EligibilityInput {
  name: string;
  running: boolean;
  /** Required: only an explicit false is a host session; missing is not_ready. */
  container: boolean;
  projectDir: string;
  tree: SessionTree | undefined;
  home: string;
  /** Required: the configured hide prefixes; missing is not_ready. */
  hideSessions: readonly string[];
  uid?: number;
}

/** Ready means: host, running, usable team, matched lead pane, CLI installed and not hidden. One fixed word. */
export function eligibleNow(input: EligibilityInput): Eligibility {
  if (input === null || typeof input !== "object") return "not_ready";
  const { name, running, container, projectDir, tree, home, hideSessions, uid } = input;
  if (typeof name !== "string" || !isSessionName(name)) return "not_ready";
  if (container !== false) return "not_ready";
  if (running !== true) return "not_ready";
  if (typeof projectDir !== "string" || projectDir.length === 0) return "not_ready";
  if (typeof home !== "string" || home.length === 0) return "not_ready";
  if (!Array.isArray(hideSessions)) return "not_ready";
  if (hideSessions.some((p) => typeof p === "string" && p.length > 0 && name.startsWith(p))) return "not_ready";
  try {
    if (!queueCliInstalled(home)) return "not_ready";
  } catch {
    return "not_ready";
  }
  if (tree === undefined || tree === null || typeof tree !== "object") return "not_ready";
  let dir: string;
  try {
    dir = queueDir(home);
  } catch {
    return "not_ready";
  }
  let rec;
  try {
    rec = readRecord(dir, name, projectDir, uid);
  } catch {
    return "not_ready";
  }
  if (rec === null || rec === UNUSABLE_RECORD || rec === OTHER_PROJECT_RECORD || typeof rec !== "object") return "not_ready";
  let team;
  try {
    team = readTeam(rec.dir, name, uid === undefined ? undefined : { uid });
  } catch {
    return "not_ready";
  }
  if (!team.ok) return "not_ready";
  try {
    return matchLead(tree, { pane: team.leadPane, terminal: team.leadTerminal }).matches ? "ready" : "not_ready";
  } catch {
    return "not_ready";
  }
}
