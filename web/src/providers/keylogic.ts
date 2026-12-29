// [lc130-u3d] The two calls of key entry (lc130-p3) and the fixed words for their answers. Server text is never shown.
import { ENDPOINT_ID_RE, PROVIDER_KEY_PROVIDERS, PROVIDER_KEY_REASONS, type ProviderKeyExisting, type ProviderKeyReason } from "../../../src/shared/providers.ts";
import type { SetupProviderRow } from "../../../src/shared/setup.ts";

const PATH = "/api/provider-key";

export const takesKey = (row: Pick<SetupProviderRow, "id" | "kind">): boolean =>
  (row.kind === "builtin" && (PROVIDER_KEY_PROVIDERS as readonly string[]).includes(row.id)) || (row.kind === "endpoint" && ENDPOINT_ID_RE.test(row.id));

export const KEY_WORDS: Record<ProviderKeyReason, string> = {
  not_private: "Other accounts on this computer could change pi's files, so Relay does not pass a key to them. Making your home folder private (chmod 700 ~) also stops other accounts and some services from reading it.",
  foreign_owner: "Some of pi's files belong to another account, so Relay does not pass a key to them.",
  leaves_folder: "pi's install links to files outside its own folder, so Relay does not pass a key to it.",
  too_large: "Relay could not check all of pi's files, so it does not pass a key to them.",
  version: "Key entry was not tested with this version of pi.",
  layout: "pi is installed in a way Relay does not know.",
  wrong_folder: "pi uses another settings folder (PI_CODING_AGENT_DIR) than the one Relay would write to.",
  auth_broken: "pi's auth.json could not be read. Nothing was changed.",
  auth_open: "Other accounts can read pi's auth.json, so the keys in it may be known to others. Run chmod 600 ~/.pi/agent/auth.json, then try again.",
  auth_unsafe: "pi's auth.json is a link or belongs to another account. Nothing was changed.",
  transport: "This connection is not safe for a key. Use a browser on the computer Relay runs on, or https through a proxy on that computer.",
  moved: "pi's models.json sends this provider to another address, and that address would get the key.",
  models_json: "Relay could not read pi's models.json safely. Fix the file and its permissions (chmod 600), then try again.",
  unknown_provider: "Relay does not take a key for this provider.",
  bad_request: "The server did not accept the request.",
  bad_key: "Relay does not save this key: it takes no spaces, no $ and no leading !, at most 1024 characters.",
  exists: "A credential is already saved for this provider.",
  changed: "The saved login changed while you were entering the key. Nothing was saved. Paste the key again.",
  locked: "Another program is using pi's auth.json. Try again in a moment.",
  more_prompts: "pi asks for more than a key for this provider.",
  unsure: "The key may have been saved, but Relay could not confirm it. Check with Test reply before you enter it again.",
  failed: "Relay could not do this with pi.",
};
/** Refusals that another try with the field can get past; every other one takes the field away. */
const AGAIN: readonly ProviderKeyReason[] = ["bad_key", "bad_request", "exists", "changed", "locked", "failed"];
/** Refused before the body was read: nothing was saved. */
const REFUSED = { text: KEY_WORDS.bad_request, again: true };
const HTTP: Record<number, { text: string; again: boolean }> = {
  400: REFUSED, 411: REFUSED, 413: REFUSED, 415: REFUSED,
  401: { text: "Your login ended. Sign in to Relay again.", again: false },
  403: { text: KEY_WORDS.transport, again: false },
  404: { text: "This server does not offer key entry.", again: false },
  429: { text: "Too many tries. Wait a minute, then try again.", again: true },
  503: { text: "Another key is being saved. Try again in a few seconds.", again: true },
};
const word = (v: unknown): ProviderKeyReason => ((PROVIDER_KEY_REASONS as readonly unknown[]).includes(v) ? (v as ProviderKeyReason) : "failed");

async function call(url: string, init: RequestInit): Promise<{ status: number; body?: Record<string, unknown> }> {
  try {
    const res = await fetch(url, { ...init, credentials: "same-origin" });
    if (!res.ok) return { status: res.status };
    const body = (await res.json()) as unknown;
    return { status: res.status, ...(typeof body === "object" && body !== null && !Array.isArray(body) ? { body: body as Record<string, unknown> } : {}) };
  } catch {
    return { status: 0 };
  }
}

/** [lc130-u3e] Plain http from another computer: the key would cross the network before the server's 403, so nothing is sent (localhost counts as secure). */
const insecure = (): boolean => (globalThis as { isSecureContext?: boolean }).isSecureContext === false;

export async function askKeyEntry(provider: string): Promise<{ available: true } | { available: false; text: string }> {
  if (insecure()) return { available: false, text: KEY_WORDS.transport };
  const { status, body } = await call(`${PATH}?provider=${encodeURIComponent(provider)}`, {});
  if (body?.available === true) return { available: true };
  if (body?.available === false) return { available: false, text: KEY_WORDS[word(body.reason)] };
  return { available: false, text: HTTP[status]?.text ?? "Relay could not be asked. Try again." };
}

/** `maybe` [lc130-u3g]: the key may be saved all the same, so the rows are worth asking again. */
export type KeySaved = { ok: true } | { ok: false; text: string; again: boolean; existing?: ProviderKeyExisting; changed?: true; maybe?: true };

/** The one place the key leaves the page: the body of this POST. */
export async function sendKey(provider: string, key: string, replace: ProviderKeyExisting | undefined): Promise<KeySaved> {
  if (insecure()) return { ok: false, text: KEY_WORDS.transport, again: false };
  const { status, body } = await call(PATH, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider, key, ...(replace !== undefined ? { replace } : {}), confirm: true }) });
  if (body?.ok === true) return { ok: true };
  if (body?.ok === false) {
    const reason = word(body.reason);
    const existing = (reason === "exists" || reason === "changed") && (body.existing === "key" || body.existing === "subscription") ? body.existing : undefined;
    return { ok: false, text: KEY_WORDS[reason], again: AGAIN.includes(reason), ...(reason === "changed" ? { changed: true as const } : {}), ...(reason === "unsure" ? { maybe: true as const } : {}), ...(existing !== undefined ? { existing } : {}) };
  }
  const known = HTTP[status];
  if (known !== undefined) return { ok: false, ...known };
  // no readable answer: the server may have saved it, so no resend is offered
  return { ok: false, text: "The answer did not arrive: the key may have been saved. Check with Test reply before you enter it again.", again: false, maybe: true };
}
