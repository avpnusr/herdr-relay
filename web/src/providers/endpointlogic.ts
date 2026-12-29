// [lc130-u2b] What the endpoint form may say. Only fixed words: a server sentence or an upstream text is never shown.
import { ENDPOINT_CONTEXT_MAX, ENDPOINT_CONTEXT_MIN, ENDPOINT_LABEL_MAX, parseEndpointForm, parseEndpointUrlShape, type AddressClass, type EndpointForm, type EndpointObstacle, type ProvidersErrorCode } from "../../../src/shared/providers.ts";
import { TEAM_MODEL_RE } from "../../../src/shared/team.ts";

/** What the endpoint form and a connection's panel ask; the diagnostics summary has its own screen. */
export type Asked = "providers.discover" | "providers.preview" | "providers.connect" | "providers.refs" | "providers.detach";
export interface EndpointDraft { label: string; url: string; needsKey: boolean; model: string; context: string }
export const OLLAMA: EndpointDraft = { label: "Ollama (local)", url: "http://localhost:11434/v1", needsKey: false, model: "", context: "" };
export const OTHER: EndpointDraft = { label: "", url: "", needsKey: false, model: "", context: "" };

export const formOf = (d: EndpointDraft): EndpointForm => ({ label: d.label.trim(), url: d.url.trim(), api: "openai-completions", needsKey: d.needsKey, model: d.model.trim(), contextWindow: /^[0-9]+$/.test(d.context.trim()) ? Number(d.context.trim()) : 0 });

export type Field = "label" | "url" | "model" | "context";
/** Empty = the server's parser takes the form. */
export function formProblems(d: EndpointDraft): Partial<Record<Field, string>> {
  const f = formOf(d);
  const out: Partial<Record<Field, string>> = {};
  if (f.label === "" || f.label.length > ENDPOINT_LABEL_MAX || f.label.startsWith("!") || f.label.includes("$")) out.label = `Give it a name of at most ${ENDPOINT_LABEL_MAX} characters, without $ and not starting with !`;
  if (parseEndpointUrlShape(f.url) === undefined) out.url = "An address like http://localhost:1234/v1, without user name, ? or #";
  if (!TEAM_MODEL_RE.test(f.model)) out.model = "The model id as the server names it, for example qwen3:8b";
  if (f.contextWindow < ENDPOINT_CONTEXT_MIN || f.contextWindow > ENDPOINT_CONTEXT_MAX) out.context = `A whole number from ${ENDPOINT_CONTEXT_MIN} to ${ENDPOINT_CONTEXT_MAX}`;
  // a rule the lines above miss (a control character in the name): never send what the server drops
  if (Object.keys(out).length === 0 && parseEndpointForm(f) === undefined) out.label = "Use plain text for the name";
  return out;
}

export const WHERE: Record<AddressClass, string> = {
  this_computer: "this computer (the server, not your phone)",
  network: "a computer on your network",
  public: "a server on the internet",
};
export const CONSENT: Partial<Record<AddressClass, string>> = {
  network: "Send requests to a computer on my network. What the agents read, code included, goes to it.",
  public: "Send requests to a server on the internet. What the agents read, code included, goes to it, and it may cost money.",
};

export const OBSTACLE: Record<EndpointObstacle, string> = {
  comments: "pi's models.json has comments, which a rewrite would delete. Add the entry below yourself, inside the braces of \"providers\", with a comma between entries. Then press Check again.",
  invalid: "pi's models.json is not valid JSON. Fix the file, then preview again.",
  symlink: "pi's models.json is a link, which Relay does not write through. Add the entry below yourself, inside the braces of \"providers\", with a comma between entries. Then press Check again.",
  mode: "Other users may read pi's models.json. Run chmod 600 on it, then preview again.",
};

export const othersText = (n: number): string => (n === 0 ? "The file has no other provider." : n === 1 ? "1 other provider stays as it is." : `${n} other providers stay as they are.`);

const WORDS: Record<Exclude<ProvidersErrorCode | "lost", "failed">, string> = {
  bad_request: "The server did not accept these values. Change them and try again.",
  not_found: "That preview is gone. Preview again.",
  busy: "Another provider action is running. Try again in a moment.",
  limit: "Too many tries. Wait a minute, then try again.",
  changed: "pi's settings changed since the preview. Preview again.",
  confirm: "The confirmation was missing. Preview again and confirm.",
  address: "Relay does not use this address. Use http:// only for this computer or your network, https:// for a server on the internet, and not Relay's own port.",
  login: "The server wants a key, so Relay cannot read its model list. Type the model id by hand.",
  offline: "The server did not answer. Check that it runs and that the address is right from the computer Relay runs on, then try again.",
  model_too_long: "The model id is too long for the provider id Relay creates. Use a shorter model id.",
  block_fields: "models.json has fields in this endpoint's block that Relay does not write. Remove them in pi, then preview again.",
  lost: "The connection was lost. Try again.",
};
const FAILED: Record<Asked, string> = {
  "providers.discover": "The model list could not be read. Check that the address ends in the API path (often /v1), or type the model id by hand.",
  "providers.preview": "The preview failed. Check that pi starts and that its models.json is readable, then preview again.",
  "providers.connect": "Connecting failed. Check that pi starts and that its models.json is valid JSON readable only by you, then preview again.",
  "providers.refs": "Relay could not read what uses this connection. Nothing was changed.",
  "providers.detach": "Disconnecting failed. Check that pi's models.json is valid JSON without comments and readable only by you, then look again.",
};
/** A connection's panel says these differently: there is no preview there [lc130-u2g]. */
const DETACH: Partial<Record<ProvidersErrorCode | "lost", string>> = {
  changed: "Something changed since this list was made. Look again.",
  not_found: "Relay has no record of this connection any more. Look again.",
  lost: "The connection was lost. Press Check again before you try again.",
};

/**
 * [lc130-u3g] A failed disconnect may have removed something already. The server says so only inside its `why` sentence, so two of its
 * fixed phrases are looked for (service.ts); the sentence itself is never shown. `ticked` = the key was asked to be removed too.
 */
export function detachText(code: ProvidersErrorCode | "lost", why: string | undefined, ticked: boolean): string {
  const base = why?.includes("could not be rolled back") === true
    ? "Disconnecting failed and the files could not be put back: the entry may already be gone. Look again."
    : refusalText(code, "providers.detach");
  if (why?.endsWith("the key was already removed") === true) return `${base} The key Relay saved is already removed.`;
  if (!ticked || (code !== "failed" && code !== "lost")) return base; // any other refusal comes before anything is touched
  return `${base} The key may already be removed.${code === "failed" ? " If not, leave the box unticked and remove it with /logout in pi." : ""}`;
}

export function refusalText(code: ProvidersErrorCode | "lost", ref: Asked): string {
  if (ref === "providers.detach" && DETACH[code] !== undefined) return DETACH[code];
  if (code === "lost" && ref === "providers.connect") return "The connection was lost. Check the list above before you connect again.";
  return code === "failed" ? FAILED[ref] : WORDS[code];
}
