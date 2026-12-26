// The container-runtime seam ([lc35] T7): the lifecycle depends on this interface, the
// runtime assembly (T9b) implements it, the fakes record it. The lifecycle NEVER touches
// podman, paths or the mode file itself - every container decision goes through begin/stopped/
// forget/remove/stopUnit. Per A1 the net units live HERE (T9 fakes them, T13/T9b
// implement). Nothing here touches the host path: with `containers` absent the lifecycle is
// byte for byte today (the GUARD rows).
import type { ContainerSpec } from "./podmanargv.ts";
import type { PtySize } from "./ptysize.ts";
import type { Reach, CliSession } from "./herdr/cli.ts";
import type { ContainerWhy } from "../shared/containers.ts";
import type { Run } from "./teamrun.ts";

/** The net-unit manager (T13 implements): started/stopped by the runtime, never by the lifecycle. */
export type { NetUnits } from "./netunit.ts"; // [T13-fix M2] ONE definition, owned by netunit.ts

/**
 * One container session start. `socket`/`reach` resolve once the runtime finished its
 * ownership proof and reach build (the fake runtime in the tests resolves at once).
 * `failed` is the best-effort rollback: remove the entry (new), stop the net unit, remove
 * the reach dirs AND the container dir it created - the lifecycle's host-side cleanupNew
 * never sees a container dir (A2: it lives under <dataDir>, not the real config root).
 */
export interface ContainerStart {
  /** For cli.spawnServer: the hardened podman argv (the scan runs inside spawnServer). */
  spec: ContainerSpec;
  /** The app data dir: cli.spawnServer derives and enforces the env-file path from it. */
  dataDir: string;
  /** The ownership proof for THIS container (confirmOurs calls it with the runtime's socket). */
  owns(socket: string, mainPid: number, unit: string): Promise<boolean>;
  /** The reach socket path once the init pid is known (undefined = never came up). */
  socket(): Promise<string | undefined>;
  /** [A1-confirmed] starts the NET unit AFTER the container unit is up (BindsTo needs it
   *  to exist): the lifecycle calls this right after spawnServer resolves and BEFORE the
   *  ownership proof. A failure throws why:'net' - the lifecycle stops the container
   *  unit and runs the full rollback (the container is already running: mandatory). */
  afterSpawn(): Promise<void>;
  /** [T7-fix] the Reach for the CLI wrappers (A2's {root, dataDir}) once built. */
  reach(): Promise<Reach | undefined>;
  /** Best effort: remove the entry (new), stop the net unit, remove the reach dirs -
   *  and REMOVE the container dir it created (A2: the host cleanupNew lstat path is
   *  irrelevant for containers; the dir under <dataDir> is the runtime's business). */
  failed(): Promise<void>;
}

export interface ContainerRuntime {
  /** The mode-file verdict: "refused" means the file is unreadable/corrupt - never start. */
  mode(name: string): "host" | "podman" | "refused";
  /** [T17-fix2] the pane size of a running container session: the runtime owns the init
   *  state (the post-spawn cache), the caller passes the processInfo/stty/openPty seams. */
  paneSize(name: string, pane: string, seams: { processInfo(session: string, pane: string, reach?: { root: string; dataDir: string }): Promise<number[]>; stty(fd: number): Promise<PtySize | undefined>; openPty(hostPid: number): Promise<{ fd: number; rdev: number } | undefined>; close(fd: number): void; isPtyMajor(rdev: number): boolean }): Promise<PtySize | undefined>;
  /** [T17-fix2] the init info of a live session (the post-spawn cache) for the pane-size wiring. */
  initOf?(name: string): { pid: number; scope: string } | undefined;
  /** [T17-fix M3] the startup adoption: rebuild the in-memory state from the mode entry
   *  (dir, unit) and mark live - after a web-UI restart list() shows the still-running
   *  container session, and a START answers exists (the begin live-unit check). */
  adopt(name: string): void;
  /** [T7-fix] the CONTAINER half of the session list (mode-file entries + unit state):
   *  the lifecycle merges it into the host list for the name lookup (never for the
   *  host limits); the hub's deps.list uses the same source. */
  list(): CliSession[];
  /**
   * The one entry entry point for new and start. Throws Error with .why (ContainerWhy) for every
   * refusal: cap (the container cap), root (roots/forbidden/.git), mode (the corrupt file),
   * net (the proxy). "off" is NOT a begin token: it is the missing runtime itself.
   * [lc40] T6] a TEAM begin carries `team` (the agent count) and runs the capability gate
   *  first; the retired team-in-container refusal is gone (a team runs IN the container).
   *
   * [secrev t3, a contract the lifecycle RELIES ON] begin rolls back its OWN partial work
   * when it throws - the kind:'new' mode entry, the dirs it created, the net unit it
   * started: the lifecycle has NO ContainerStart to call failed() on when begin throws.
   */
  begin(o: { kind: "new" | "start"; name: string; unit: string; cwd?: string; fp: string; team?: number }): Promise<ContainerStart>;
  /** [lc40] T3] the agent count of a TEAM container session (integer 2..17), read from
   *  the mode entry; undefined = a solo entry or no entry. */
  teamSize?(name: string): number | undefined;
  /** [lc40] T5] the team-start exec runner: builds the hardened `podman exec` after a
   *  FRESH proof and runs it (runExec semantics; 124 = timedOut). undefined = refused
   *  (notteam/owner/trust/argv, audited container_team_exec_refused) - the lifecycle
   *  tallies script_failed. */
  execTeam?(name: string, o: { roles: readonly string[]; deadlineMs: number }): Promise<Run | undefined>;
  /** [lc40] T5] path-boundary overlap with any container entry's dir (the host-overlap
   *  defence; a corrupt mode file answers false - the lifecycle's mode refusal wins). */
  overlapsDir?(dir: string): boolean;
  /**
   * After a stop: the net unit, the proxy dir, the reach dir.
   *
   * [secrev t2, a contract the lifecycle RELIES ON] stopped runs even after a FAILED herdr
   * stop (the lifecycle calls it in a finally), so the container may still be RUNNING when
   * it executes: guardStop runs ONLY once the unit is INACTIVE (check the unit state; still
   * active -> skip/defer guardStop, never scan a live repo as final). A tamper verdict is
   * PERSISTED as a `gitTamper` mark in the mode entry (a strict key) so the NEXT start
   * refuses with why:'git'.
   */
  stopped(name: string): Promise<void>; // idempotent: a stop path may run it twice
  /**
   * Delete (a podman name): the no-follow removal of <dataDir>/container-sessions/<name>
   * + the agent home + the env file, THEN the mode entry LAST. NEVER cli.deleteSession
   * ("herdr session delete" would run against the real root).
   *
   * [secrev t1, a contract the lifecycle RELIES ON] the entry goes LAST: ONLY after the
   * dir/agent-home/env-file removals all succeed. A mid-way failure THROWS and the mode
   * entry SURVIVES (a retry works); never the entry first.
   */
  remove(name: string): Promise<void>;
  /** Delete (a host name): the mode entry only, after the caller's cli.deleteSession. */
  forget(name: string): Promise<void>;
  /** The hub's reach for a running container session (undefined = a host session, or a broken reach). */
  reachOf(name: string): (Reach & { socket: string; env: NodeJS.ProcessEnv }) | undefined;
  /** [T7-fix m2] stop the container unit directly: the fallback when the reach is gone
   *  or the herdr stop failed. MUST be best-effort and idempotent: the lifecycle calls it
   *  from two stop paths and a retry must never wedge. [T9-fix m4] the unit of the LAST
   *  start persists in the mode entry, so this works from the entry alone after a restart. */
  stopUnit(name: string): Promise<void>;
  /** [lc102] the project folder of a container session (the mode entry); undefined = no entry. */
  projectDir?(name: string): string | undefined;
  /* [T9-fix M1+/m4 - the T16 CONTRACT] a container that exits BY ITSELF (no stopped()
   *  call) must get the same STOP-side guardStop: T16's reconcile hooks the check into
   *  its 'unit gone' transition (poll the entries' units; a gone unit + a still-present
   *  entry -> run the guardStop scan + the gitTamper persistence, then reap). T16 also
   *  rebuilds list()'s live set from the units at startup (adopt) and reaps orphans;
   *  until then a restarted web-UI lists container sessions stopped. */
}
