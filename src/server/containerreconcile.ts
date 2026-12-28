// [lc35] T16: the startup reconcile. Runs ONCE at startup, right after netUnits.adopt():
// the container list comes from `podman ps -a` filtered by THIS instance's label (the
// mode file alone cannot prove a container exists); an ACTIVE unit is adopted (kept,
// listed - its proxy keeps running, the hub re-proves via the reach); a container whose
// unit is gone is an ORPHAN: removed with `podman rm -f` only when EVERY check holds
// (the exact name shape, the session label, THIS instance's label, the unit not active).
// Another instance's containers never even appear (the label filter). Mode-file entries
// without a session dir are the owner's data: never touched, reported in the audit count.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NetUnits } from "./netunit.ts"; // [T13-fix M2] the ONE NetUnits type
import { activeStateIsLive } from "./containerunits.ts"; // [T17-fix m4] the live-state semantics
import type { SessionModes } from "./sessionmodes.ts";

export interface ReconcileDeps {
  modes: SessionModes;
  netUnits: NetUnits;
  podman(args: string[]): Promise<{ code: number; stdout: string }>;
  systemctl(args: string[]): Promise<{ code: number; stdout: string }>;
  instance: string;
  /** [T16-m2] the app data dir: the stale check reads <dataDir>/container-sessions/<name>. */
  dataDir: string;
  /** [af2-host A3-2] a container whose unit is gone runs the STOP-side scan after it is reaped; the unit it was made for is passed so the caller can ignore a newer session. */
  onUnitGone?: (name: string, unit: string) => Promise<void>;
  /** [af2-host-r2 P2-2] name -> unit snapshot taken before the first await (containersFor takes it before netUnits.adopt); the start-up scan only touches entries whose unit still equals its snapshot. */
  owedUnits?: ReadonlyMap<string, string>;
  audit: { log(event: string, fields?: Record<string, string | number>): void };
}

const CTR_RE = /^herdr-webui-[A-Za-z0-9._-]{1,64}-[0-9a-f]{8}$/;

/** The cap count: the file's entries plus hub-running sessions NOT yet in the file,
 *  once each (a session in both counts ONCE). The caller passes the hub's running names
 *  (the runtime's begin adds its own +1 for the name being created - the two agree when
 *  the begin name is either in the hub list or in the file, which the lifecycle's
 *  exists checks guarantee). */
export function capUsed(modes: Pick<SessionModes, "names">, hubRunning: readonly string[]): number {
  const names = new Set(modes.names());
  for (const n of hubRunning) names.add(n);
  return names.size;
}

/** [af2-host-r2 P2-2] the entries that owe a STOP scan: unit present, no tamper verdict, stopScanned exactly false. */
export const owedStopScans = (modes: Pick<SessionModes, "names" | "get">): Map<string, string> => {
  const out = new Map<string, string>();
  for (const n of modes.names()) {
    const e = modes.get(n);
    if (e !== undefined && e.unit !== undefined && e.gitTamper !== true && e.stopScanned === false) out.set(n, e.unit);
  }
  return out;
};

export async function reconcile(deps: ReconcileDeps): Promise<{ adopted: string[]; removed: string[] }> {
  const adopted: string[] = [];
  const removed: string[] = [];
  const owed = deps.owedUnits ?? owedStopScans(deps.modes); // [af2-host-r2 P2-2] snapshot BEFORE the first await
  const ps = await deps.podman(["ps", "-a", "--filter", `label=herdr-webui.instance=${deps.instance}`, "--format", "{{.Names}}"]).catch(() => undefined);
  if (ps === undefined || ps.code !== 0) return { adopted, removed }; // a failing ps: nothing removed, nothing adopted
  const names = ps.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  const handledUnits = new Set<string>(); // [af2-host-r P1-1] only this exact unit was handled
  for (const ctr of names) {
    if (!CTR_RE.test(ctr)) continue; // a foreign name shape: kept, never passed to argv
    const sess = ctr.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, "");
    const unit = `${ctr}.service`;
    handledUnits.add(unit);
    // the session label was already filtered by ps (the label filter is THIS instance's);
    // the unit state decides adopt vs reap
    // [T17-fix m4] the live check: `systemctl --user show -p ActiveState --value` +
    // activeStateIsLive (activating/deactivating/reloading are LIVE). [review HIGH 2b]
    // a THROWN runner reads as 'unknown' = LIVE: the destructive `podman rm -f` path
    // fails CLOSED - never let a systemctl hiccup reap a possibly-live container.
    const active = await deps.systemctl(["--user", "show", "-p", "ActiveState", "--value", "--", unit]).catch(() => ({ code: 1, stdout: "unknown" }));
    const isActive = activeStateIsLive(active.stdout.trim());
    if (isActive) {
      adopted.push(sess); // kept: its proxy keeps running, the hub re-proves via the reach
      continue;
    }
    // the unit is gone: an orphan. [af2-host A3-2] remove it first, then run the
    // STOP-side scan (a container that exited by itself while the service was down).
    // [af2-host-r2 P2-3] --time 2: a container ignoring SIGTERM must not hold rm -f past the runner's 10 s bound
    const rm = await deps.podman(["rm", "-f", "--time", "2", ctr]).catch(() => ({ code: 1, stdout: "" }));
    if (rm.code === 0) {
      removed.push(sess);
      if (deps.onUnitGone !== undefined) await deps.onUnitGone(sess, unit).catch(() => {});
    } else {
      deps.audit.log("container_orphan_remove_failed", { name: sess }); // once, never a throw
      const e = deps.modes.get(sess);
      if (e !== undefined && e.unit === unit) {
        const next = { ...e, gitUnverified: true };
        if (deps.modes.set(sess, next) !== "ok" && deps.modes.set(sess, next) !== "ok") deps.audit.log("container_git_tamper_unstored", { name: sess });
      }
    }
  }
  if (removed.length > 0) deps.audit.log("container_orphan_removed", { count: removed.length });
  // [af2-host-r P1-2] a container that vanished while the service was down (podman --rm)
  // leaves only the mode entry. Scan it once when its unit is not active - but only
  // when the entry says the running session's STOP scan is still owed (stopScanned ===
  // false) and no verdict exists. Old entries (field absent) and entries whose STOP
  // scan already ran (true) are never re-judged: the owner's later .git/config edit
  // must not become tamper. A failing systemctl fails closed (activeStateIsLive).
  for (const [n, unit] of owed) {
    const e = deps.modes.get(n);
    if (e === undefined || e.unit !== unit) continue; // [af2-host-r2 P2-2] a new unit (a just-started session) is never touched
    if (e.gitTamper === true || e.stopScanned !== false) continue;
    if (handledUnits.has(unit)) continue;
    const active = await deps.systemctl(["--user", "show", "-p", "ActiveState", "--value", "--", unit]).catch(() => ({ code: 1, stdout: "unknown" }));
    if (activeStateIsLive(active.stdout.trim())) continue;
    if (deps.onUnitGone !== undefined) await deps.onUnitGone(n, unit).catch(() => {});
  }
  // mode-file entries: only those whose SESSION DIR is gone count as stale (T16-m2) -
  // a stopped-but-intact session is legitimate data and never fires the audit
  let stale = 0;
  for (const n of deps.modes.names()) {
    if (adopted.includes(n) || removed.includes(n)) continue;
    if (!existsSync(join(deps.dataDir, "container-sessions", n))) stale += 1;
  }
  if (stale > 0) deps.audit.log("container_modes_stale", { count: stale });
  return { adopted, removed };
}
