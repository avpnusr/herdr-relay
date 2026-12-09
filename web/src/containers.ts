// Container sessions, client side (container sessions spec rev 2, T19): the pre-flight status the server pushes (`containers`), the fixed owner-facing text of every refusal token, the
// "Run in a container" choice of the New session dialog and the membership test behind the sidebar tag and the reply dialog. Nothing from the wire reaches a string except through the
// fixed WHY_TEXT table and validated session names.
import { CONTAINER_WHY, type ContainerWhy, type ContainersStatus } from "../../src/shared/containers.ts";
import { isSessionName } from "../../src/server/ids.ts";
import { containersHooks, send, signal, type Signal } from "./store.ts";

/** undefined until the first answer. */
export const containersStatus: Signal<ContainersStatus | undefined> = signal<ContainersStatus | undefined>(undefined);

const MAX_SESSIONS = 200;

/** A status from the wire: exact field types, `why` from the closed token list, at most 200 valid session names; anything else is undefined (dropped, never thrown). */
export function validContainersStatus(raw: unknown): ContainersStatus | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.enabled !== "boolean" || typeof r.ok !== "boolean") return undefined;
  if (r.why !== undefined && !(typeof r.why === "string" && (CONTAINER_WHY as readonly string[]).includes(r.why))) return undefined;
  if (!Array.isArray(r.containerSessions) || r.containerSessions.length > MAX_SESSIONS) return undefined;
  if (!r.containerSessions.every((n) => typeof n === "string" && isSessionName(n))) return undefined;
  return { enabled: r.enabled, ok: r.ok, ...(r.why !== undefined ? { why: r.why as ContainerWhy } : {}), containerSessions: [...(r.containerSessions as string[])] };
}

/** Asks for the status (the server answers with a `containers` message; 4 asks per second at most, a refusal is an error with ref "containers"). false when the socket is down. */
export const requestContainersStatus = (): boolean => send({ t: "containers.status" });

/** One fixed text per refusal token (a Record over the shared list: a new token without a text does not compile). Short, no paths. */
export const WHY_TEXT: Record<ContainerWhy, string> = {
  off: "Container sessions are not enabled on this server.",
  podman: "Podman is not installed on the server.",
  rootless: "Podman on the server is not running rootless.",
  image: "The container image is not built yet. Build it on the server first.",
  cgroup: "The server's user may not limit container resources (cgroup delegation is missing).",
  uidmap: "The server is missing newuidmap, which rootless containers need.",
  root: "This folder is not allowed for container sessions.",
  git: "The project's .git/config changed since the last container run: review it, then remove and recreate the container session.",
  cap: "The container session limit is reached. Stop or delete one first.",
  mode: "The container mode file is unreadable. Check the server log.",
  team: "Teams do not run in containers yet.",
  team_container: "Teams do not run in containers yet.",
  net: "The network proxy is not ready.",
  busy: "The server is busy with another container. Try again in a moment.",
  attach: "Attach picture is not available in container sessions yet.",
  name: "This session name is too long for a container session.",
};

/** The text of a refusal `why` (a failed session.progress), or undefined for a token that is not a container one. */
export const containerRefusalText = (why: string | undefined): string | undefined => (why !== undefined && Object.hasOwn(WHY_TEXT, why) ? WHY_TEXT[why as ContainerWhy] : undefined);

/**
 * The "Run in a container" row of the New session dialog. Shown only when containers are enabled AND the pre-flight passes (a proxy that is not ready means the option is not reachable:
 * `why: "net"` hides it); disabled with the fixed team text in Team mode; enabled but not ok: no checkbox, a one-line hint with the reason.
 */
export function containerChoice(s: ContainersStatus | undefined, team: boolean): { show: boolean; disabled: boolean; text?: string } {
  if (s === undefined || !s.enabled) return { show: false, disabled: false };
  if (!s.ok) return { show: false, disabled: false, text: WHY_TEXT[s.why ?? "off"] };
  return team ? { show: true, disabled: true, text: WHY_TEXT.team_container } : { show: true, disabled: false };
}

/**
 * The ONE rule for the literal `container: true` of a new session (the dialog and Shell both use it): ticked AND the box is offered AND enabled. Team mode = at least one picked role
 * (zero picked roles is a Solo start), which disables the box; no status, a not-ok status or no proxy means no flag.
 */
export function containerFlag(ticked: boolean, s: ContainersStatus | undefined, roles: readonly string[] | undefined): true | undefined {
  const c = containerChoice(s, roles !== undefined && roles.length > 0);
  return ticked && c.show && !c.disabled ? true : undefined;
}

/** Membership in the status list (an array lookup: a session called `constructor` is not a prototype member). */
export const isContainerSession = (s: ContainersStatus | undefined, name: string): boolean => s !== undefined && s.containerSessions.includes(name);

containersHooks.status = (raw) => { const v = validContainersStatus(raw); if (v !== undefined) containersStatus.set(v); }; // a malformed status leaves the last one
containersHooks.reset = () => { containersStatus.set(undefined); };
containersHooks.error = () => { /* a refused ask leaves the last status; the store routes the error here so it never reaches the banner or an open dialog */ };
