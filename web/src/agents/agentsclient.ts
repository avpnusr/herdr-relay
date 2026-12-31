// [w114e39fb-f1] The one seam to the server: agents.* over the socket, the login-token changes over one POST. The client token is never stored here.
import {
  AGENTS_CHANGE_PATH, parseAgentsChangeAnswer, parseAgentsServerMsg,
  type AgentsChange, type AgentsChangeReason, type AgentsClientMsg, type AgentsRequestMsg, type AgentsResultMsg, type AgentsStateMsg,
} from "../../../src/shared/agentui.ts";
import type { ClientMsg } from "../../../src/shared/protocol.ts";
import { agentsHooks, send, signal } from "../store.ts";
import { RESULT_WORDS } from "./agentslogic.ts";

/** Tests replace both. shortcut: the cast goes once protocol.ts lists agents.* in ClientMsg. */
export const agentsIo = {
  send: (m: AgentsClientMsg): boolean => send(m as unknown as ClientMsg),
  fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init),
};

/** `results` by op, so a later answer takes nothing from an earlier button; `refused` is the last answer that named neither an op nor a
 *  request. `view` is the last request asked for, `noView` why one did not come. */
export const agents = signal<{
  state?: AgentsStateMsg; unreadable?: true; results?: Record<string, AgentsResultMsg>; refused?: AgentsResultMsg;
  view?: AgentsRequestMsg; noView?: { id: string; text: string };
}>({});
export const resetAgents = (): void => agents.set({});

/** store.ts hands every `agents.*` message here (below); only what the strict parser takes is shown. */
export function receiveAgents(m: unknown): void {
  const p = parseAgentsServerMsg(JSON.stringify(m));
  const now = agents.get();
  if (p === undefined) {
    const { t, id } = (m ?? {}) as { t?: unknown; id?: unknown };
    agents.set({ ...now, unreadable: true, ...(t === "agents.request" && typeof id === "string" ? { noView: { id, text: "The server's answer could not be read. Reload the page." } } : {}) });
  } else if (p.t === "agents.state") {
    const { unreadable: _u, refused: _r, ...kept } = now;
    agents.set({ ...kept, state: p });
  } else if (p.t === "agents.request") {
    const { unreadable: _u, noView: _n, ...kept } = now;
    agents.set({ ...kept, view: p });
  } else if (p.op !== undefined) agents.set({ ...now, results: { ...now.results, [p.op]: p } });
  else if (!p.ok && p.id !== undefined) agents.set({ ...now, noView: { id: p.id, text: RESULT_WORDS[p.code] } });
  else agents.set({ ...now, refused: p });
}

agentsHooks.msg = receiveAgents;
agentsHooks.reset = resetAgents;

/** One intent, one op: 16 hex characters. */
export const newOp = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");

const REASONS: Record<AgentsChangeReason, string> = {
  bad_request: "The server did not accept the request.",
  bad_token: "That is not the login token.",
  rate_limited: "Too many tries. Wait 10 minutes, then try again.",
  changed: "This changed meanwhile. Look again, then try again.",
  not_found: "It no longer exists.",
  limit: "A limit is reached.",
  not_ready: "A chosen session is not ready.",
  off: "Integrations is off. Turn it on first.",
  paused: "Integrations is paused. The reason is shown at the top.",
  port_in_use: "Another program uses that port.",
  proxy_refused: "Proxy mode was refused: Relay's own address has to be one specific WireGuard address, with a public name.",
  no_public_name: "Set a public name under Port and proxy first.",
  files: "Relay cannot use its agent API files.",
  write_failed: "Relay could not write its files.",
  failed: "Relay could not do this.",
};
const HTTP: Record<number, string> = {
  401: "Your login ended. Sign in to Relay again.",
  403: "The server refused this request.",
  404: "This server does not offer Integrations.",
  429: REASONS.rate_limited,
};
const LOST = "No clear answer: the change may have been made. Look at the list before you try again. A new token that did not arrive cannot be shown; rotate it.";

export type ChangeAnswer = { ok: true; integration?: string; clientToken?: string; expiresAt?: number; clientId?: string } | { ok: false; text: string };

/** The only place the login token leaves the page: the body of this POST. */
export async function sendChange(loginToken: string, change: AgentsChange): Promise<ChangeAnswer> {
  let status = 0, body = "";
  try {
    const res = await agentsIo.fetch(AGENTS_CHANGE_PATH, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ loginToken, change }) });
    status = res.status;
    body = await res.text();
  } catch {
    return { ok: false, text: LOST };
  }
  const a = parseAgentsChangeAnswer(body);
  if (a === undefined) return { ok: false, text: HTTP[status] ?? LOST };
  return a.ok ? a : { ok: false, text: REASONS[a.reason] };
}
