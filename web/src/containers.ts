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
  podman: "Podman (or its OCI runtime) is missing or too old on the server.",
  rootless: "Podman on the server is not running rootless.",
  image: "The container image is missing or too old for this feature. Rebuild it on the server.",
  cgroup: "The server's user may not limit container resources (cgroup delegation is missing).",
  uidmap: "The server is missing newuidmap, which rootless containers need.",
  root: "This folder is not allowed for container sessions.",
  git: "The project's .git folder changed or redirects git, or the project tree holds a nested repository, a bare repository layout, a link into .git or the app data, an unreadable folder or a file name that is not valid UTF-8, or cannot be checked within the limits; check .git/config and .git/commondir as files, remove the nested or bare repository or link, fix the unreadable folder or invalid file name, without running git in that folder, then start the session again. Recreate the container session only if System health says it flagged a .git change, or if you changed .git/config yourself since the last start; for the other causes that does not help.",
  cap: "The container session limit is reached. Delete one first.",
  mode: "The container mode file is unreadable. Check the server log.",
  net: "The network proxy is not ready.",
  busy: "The server is busy with another container. Try again in a moment.",
  attach: "Attach picture is not available in container sessions yet.",
  name: "This session name is too long for a container session.",
};

/** A container team cannot change models yet (the server refuses it with team why "model"); NOT a WHY_TEXT token, that table mirrors the container tokens exactly. */
export const CONTAINER_MODEL_TEXT = "Models can't be chosen for containers yet.";

/** The text of a refusal `why` (a failed session.progress), or undefined for a token that is not a container one. */
export const containerRefusalText = (why: string | undefined): string | undefined => (why !== undefined && Object.hasOwn(WHY_TEXT, why) ? WHY_TEXT[why as ContainerWhy] : undefined);

/**
 * The "Run in a container" row of the New session dialog. Shown only when containers are enabled AND the pre-flight passes (a proxy that is not ready means the option is not reachable:
 * `why: "net"` hides it); enabled but not ok: no checkbox, a one-line hint with the reason. A team may run in a container too, so the box is never disabled.
 */
export function containerChoice(s: ContainersStatus | undefined): { show: boolean; disabled: false; text?: string } {
  if (s === undefined || !s.enabled) return { show: false, disabled: false };
  if (!s.ok) return { show: false, disabled: false, text: WHY_TEXT[s.why ?? "off"] };
  return { show: true, disabled: false };
}

/** The ONE rule for the literal `container: true` of a new session (the dialog and Shell both use it): ticked AND the box is offered; no status, a not-ok status or no proxy means no flag. */
export function containerFlag(ticked: boolean, s: ContainersStatus | undefined): true | undefined {
  return ticked && containerChoice(s).show ? true : undefined;
}

/** The extra line of the team confirm screen when the team runs in a container (fixed text, only the count varies). */
export const teamContainerConfirmText = (agents: number): string => `${agents} agents in one container; they share one Claude token and one Ollama key; project problems appear after the session exists.`;

/** Membership in the status list (an array lookup: a session called `constructor` is not a prototype member). */
export const isContainerSession = (s: ContainersStatus | undefined, name: string): boolean => s !== undefined && s.containerSessions.includes(name);

containersHooks.status = (raw) => { const v = validContainersStatus(raw); if (v !== undefined) containersStatus.set(v); }; // a malformed status leaves the last one
containersHooks.reset = () => { containersStatus.set(undefined); };
containersHooks.error = () => { /* a refused ask leaves the last status; the store routes the error here so it never reaches the banner or an open dialog */ };
