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

export async function reconcile(deps: ReconcileDeps): Promise<{ adopted: string[]; removed: string[] }> {
  const adopted: string[] = [];
  const removed: string[] = [];
  const ps = await deps.podman(["ps", "-a", "--filter", `label=herdr-webui.instance=${deps.instance}`, "--format", "{{.Names}}"]).catch(() => undefined);
  if (ps === undefined || ps.code !== 0) return { adopted, removed }; // a failing ps: nothing removed, nothing adopted
  const names = ps.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const ctr of names) {
    if (!CTR_RE.test(ctr)) continue; // a foreign name shape: kept, never passed to argv
    const sess = ctr.replace(/^herdr-webui-/, "").replace(/-[0-9a-f]{8}$/, "");
    const unit = `${ctr}.service`;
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
    // the unit is gone: an orphan. Remove it (the mode entry stays: the owner's data)
    const rm = await deps.podman(["rm", "-f", ctr]).catch(() => ({ code: 1, stdout: "" }));
    if (rm.code === 0) removed.push(sess);
    else deps.audit.log("container_orphan_remove_failed", { name: sess }); // once, never a throw
  }
  if (removed.length > 0) deps.audit.log("container_orphan_removed", { count: removed.length });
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
