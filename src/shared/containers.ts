// Shared container tokens ([lc35] T1): the fixed `why` vocabulary of the containers
// feature (the dialog hint, the pre-flight, the refusals) and the status shape sent over
// the ws. Pure data, no node: imports (this file is bundled for the browser).

export const CONTAINER_WHY = [
  "off", // containers not enabled / no runtime
  "podman", // the binary is missing, or the OCI runtime is below the team minimum
  "rootless", // not a rootless podman
  "image", // the image does not exist, its image-rev label is below the required rev, or the bridge tree is missing a package (--pull=never is always used)
  "cgroup", // cgroup v2 cpu/memory/pids not delegated
  "uidmap", // newuidmap missing
  "root", // the project dir is outside roots / in the forbidden table
  "git", // the .git tamper scan refused the project (hooks or dangerous config keys)
  "cap", // the maxSessions (or maxTeamSessions) cap is reached
  "mode", // the session-mode file is unreadable or corrupt (fail closed)
  "net", // the proxy (a sibling unit) is not available: the option is not reachable
  "busy", // the server is busy (in-flight cap)
  "attach", // Attach picture is not available in container sessions (v1)
  "name", // [BUG #6] the session name is too long for the reach socket path (sun_path 107): refused at begin with a clear why, never a silent ENOENT
] as const;

export type ContainerWhy = (typeof CONTAINER_WHY)[number];

/** [review 6] RESERVED tokens, never produced by the SERVER (kept so the wire union stays
 *  stable): `busy` - the in-flight cap is a client backoff (the attach flow), not a
 *  server refusal; `attach` - the client hides the attach UI for podman sessions without
 *  asking. [lc40] T6] the former TEAM tokens are RETIRED (a team runs IN the container
 *  now; a `Record` over this list makes every use site fail to compile). */


/** The read-only `containers.status` answer over the ws (pre-flight + the running list). */
export interface ContainersStatus {
  enabled: boolean;
  ok: boolean;
  why?: ContainerWhy;
  containerSessions: string[];
}
