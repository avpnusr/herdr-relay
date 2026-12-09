// Shared container tokens ([lc35] T1): the fixed `why` vocabulary of the containers
// feature (the dialog hint, the pre-flight, the refusals) and the status shape sent over
// the ws. Pure data, no node: imports (this file is bundled for the browser).

export const CONTAINER_WHY = [
  "off", // containers not enabled / no runtime
  "podman", // the binary is missing
  "rootless", // not a rootless podman
  "image", // the image does not exist (--pull=never is always used)
  "cgroup", // cgroup v2 cpu/memory/pids not delegated
  "uidmap", // newuidmap missing
  "root", // the project dir is outside roots / in the forbidden table
  "git", // the .git tamper scan refused the project (hooks or dangerous config keys)
  "cap", // the maxSessions cap is reached
  "mode", // the session-mode file is unreadable or corrupt (fail closed)
  "team", // the team feature requested a container (v1: teams are refused)
  "team_container", // the request asked for team + container
  "net", // the proxy (a sibling unit) is not available: the option is not reachable
  "busy", // the server is busy (in-flight cap)
  "attach", // Attach picture is not available in container sessions (v1)
  "name", // [BUG #6] the session name is too long for the reach socket path (sun_path 107): refused at begin with a clear why, never a silent ENOENT
] as const;

export type ContainerWhy = (typeof CONTAINER_WHY)[number];

/** [review 6] RESERVED tokens, never produced by the SERVER (kept so the wire union stays
 *  stable): `team`/`team_container` - the team+container combination is refused at the
 *  request surface before a why is ever built; `busy` - the in-flight cap is a client
 *  backoff (the attach flow), not a server refusal; `attach` - the client hides the
 *  attach UI for podman sessions without asking. */


/** The read-only `containers.status` answer over the ws (pre-flight + the running list). */
export interface ContainersStatus {
  enabled: boolean;
  ok: boolean;
  why?: ContainerWhy;
  containerSessions: string[];
}
