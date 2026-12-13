// [lc35] T8: the container pre-flight. Every check is read-only and --pull=never-free:
// `podman info --format json` and `podman image exists` only. Raw podman output never
// goes into an error, audit line or log (secrev m1) - only the derived why token does.
// The first failing why wins; the CALLER caches the result for 60 s (T17).
import { childEnv } from "./herdr/env.ts";
import type { ContainersConfig } from "./containersconfig.ts";
import type { ContainerWhy } from "../shared/containers.ts";

export interface PreflightDeps {
  /** Runs a read-only podman query. Never throws: a spawn error is a nonzero code.
   *  MUST time out (10 s) and resolve code -1: `podman info` hangs with a stuck pause
   *  process, and the pre-flight may never wedge a session start (T17 wires it so). */
  exec(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string }>;
  readFile(p: string): Promise<string>;
  /** [T17-fix2 fix3 P1] an X_OK existence check on an ABSOLUTE path (the real seam:
   *  `fs.access(p, X_OK)`; newuidmap/newgidmap arrive resolved, never bare names). */
  exists(bin: string): Promise<boolean>;
  /** [T17-fix2 fix3] the READABILITY gate (R_OK): the proxy script is read by node,
   *  never executed - X_OK would refuse a perfectly good 0644 source file. */
  readable(p: string): Promise<boolean>;
  env: NodeJS.ProcessEnv;
  /** The net layout (T13 wires it): absent = the option is unreachable, why 'net'.
   *  proxyScript/nodeBin must exist; the manager is checked when given. */
  net?: { proxyScript: string; nodeBin: string; manager?: string };
}

export type PreflightResult = { ok: true } | { ok: false; why: ContainerWhy };

/** [T17-fix2 fix3 P1] a bare helper name is searched on PATH (deps.env first, the
 *  process env second): the FIRST X_OK candidate wins, like command -v. An absolute
 *  name is checked as-is. Never a cwd-relative fallback.
 *  [lc41] T6, decision 14] EXPORTED (the setup wizard's containers feature probes the
 *  same helpers); preflight()'s behaviour is unchanged. */
export const resolveOnPath = async (name: string, deps: PreflightDeps): Promise<string | undefined> => {
  if (name.includes("/")) return (await deps.exists(name)) ? name : undefined;
  const pathVar = (deps.env.PATH ?? process.env.PATH ?? "");
  for (const dir of pathVar.split(":")) {
    if (dir === "" || !dir.startsWith("/")) continue; // a relative or empty PATH entry is never consulted
    const cand = `${dir}/${name}`;
    if (await deps.exists(cand)) return cand;
  }
  return undefined;
};

/** [T8-fix M2] cgroup v2 delegation: the path is cut at the USER MANAGER
 *  (`user@<uid>.service`) - the verified real shape is
 *  `0::/user.slice/user-1000.slice/user@1000.service/app.slice/herdr-webui.service` and
 *  the controllers live at `/sys/fs/cgroup/<that prefix>/cgroup.controllers`
 *  (`/sys/fs/cgroup/user-1000.slice` does NOT exist: the old slice-shaped path always
 *  answered 'cgroup' in production and the feature could never turn on). A process not
 *  under a user@ manager (a bare session scope) has no delegated controllers: refuse. */
/** [lc41] T6, decision 14] EXPORTED (the wizard probes the same controllers).
 *  [review 3] `uidOverride`: the WIZARD may run from an SSH login shell whose own
 *  /proc/self/cgroup has NO user@ segment (session-N.scope) although the user manager
 *  HAS the delegated controllers: with the uid the USER MANAGER's controllers file is
 *  read DIRECTLY. The app itself (running under user@) passes no override. */
export async function cgroupControllersOk(deps: PreflightDeps, uidOverride?: number): Promise<boolean> {
  try {
    if (uidOverride !== undefined) {
      const ctl = await deps.readFile(`/sys/fs/cgroup/user.slice/user-${uidOverride}.slice/user@${uidOverride}.service/cgroup.controllers`);
      const have = new Set(ctl.split(/\s+/));
      return ["cpu", "memory", "pids"].every((c) => have.has(c));
    }
    const self = await deps.readFile("/proc/self/cgroup");
    const line = self.split("\n").find((l) => l.startsWith("0::"));
    if (line === undefined) return false;
    const segs = line.slice(3).split("/").filter(Boolean);
    const idx = segs.findIndex((sg) => /^user@\d+\.service$/.test(sg));
    if (idx < 0) return false;
    const ctl = await deps.readFile(`/sys/fs/cgroup/${segs.slice(0, idx + 1).join("/")}/cgroup.controllers`);
    const have = new Set(ctl.split(/\s+/));
    return ["cpu", "memory", "pids"].every((c) => have.has(c));
  } catch {
    return false;
  }
}

/** [lc41] T6, decision 14] The rootless check, extracted: `podman info --format json`
 *  must answer and host.security.rootless must be === true (the real 5.4.2 shape).
 *  preflight() does NOT call this: it keeps its own SINGLE exec so the podman-missing
 *  ('podman') vs not-rootless ('rootless') why-token distinction (pinned by the GUARD
 *  rows) survives - this export is the WIZARD's probe (same shape check, one exec). */
export async function podmanRootless(cfg: ContainersConfig, deps: PreflightDeps): Promise<boolean> {
  const env = childEnv(deps.env);
  if (cfg.podmanHome !== undefined) env.HOME = cfg.podmanHome;
  try {
    const r = await deps.exec(cfg.podmanBin, ["info", "--format", "json"], env);
    if (r.code !== 0) return false;
    const info = JSON.parse(r.stdout) as { host?: { security?: { rootless?: unknown } } };
    return info?.host?.security?.rootless === true;
  } catch {
    return false;
  }
}

export async function preflight(cfg: ContainersConfig, deps: PreflightDeps, uidOverride?: number): Promise<PreflightResult> {
  // the SAME env the unit would run with: the childEnv allowlist plus HOME=podmanHome when set
  const env = childEnv(deps.env);
  if (cfg.podmanHome !== undefined) env.HOME = cfg.podmanHome;
  // 1) podman answers at all, and rootless: the ONLY output parsed, never surfaced raw.
  // [lc41] T6] podmanRootless (the export the wizard probes with) does its own exec;
  // preflight keeps its SINGLE exec here so the podman-missing vs not-rootless why
  // distinction (pinned by the GUARD rows) survives - the shape check below is the
  // same one podmanRootless applies. [T17-fix2 BUG #2] the real 5.4.2 flag is
  // host.security.rootless (host.rootless is ABSENT in the real info JSON).
  let info: unknown;
  try {
    const r = await deps.exec(cfg.podmanBin, ["info", "--format", "json"], env);
    if (r.code !== 0) return { ok: false, why: "podman" };
    info = JSON.parse(r.stdout);
  } catch {
    return { ok: false, why: "podman" };
  }
  const host = (info as { host?: { security?: { rootless?: unknown } } })?.host;
  if (host?.security?.rootless !== true) return { ok: false, why: "rootless" };
  // 2) cgroup v2: cpu/memory/pids delegated to the user slice
  if (!(await cgroupControllersOk(deps, uidOverride))) return { ok: false, why: "cgroup" };
  // 3) the image exists locally (--pull=never is always used: a missing image is a hard no)
  const img = await deps.exec(cfg.podmanBin, ["image", "exists", cfg.image], env);
  if (img.code !== 0) return { ok: false, why: "image" };
  // 4) newuidmap/newgidmap present AND executable (rootless user namespaces need both).
  // [T17-fix2 fix3 P1] the helpers arrive as BARE names from the distro: resolve them
  // against PATH (an absolute name is checked as-is), so the real `exists` (an X_OK
  // access) never answers a cwd-relative path (a bare 'newuidmap' was ALWAYS false).
  const uidmap = await resolveOnPath("newuidmap", deps);
  if (uidmap === undefined) return { ok: false, why: "uidmap" };
  const gidmap = await resolveOnPath("newgidmap", deps);
  if (gidmap === undefined) return { ok: false, why: "uidmap" };
  // 5) the net layout: no proxy, no option (T13 wires the real paths; until then 'net')
  if (deps.net === undefined) return { ok: false, why: "net" };
  if (!(await deps.readable(deps.net.proxyScript))) return { ok: false, why: "net" }; // READ by node, never executed
  if (!(await deps.exists(deps.net.nodeBin))) return { ok: false, why: "net" };
  if (deps.net.manager !== undefined && !(await deps.exists(deps.net.manager))) return { ok: false, why: "net" };
  return { ok: true };
}
