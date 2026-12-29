// [lc130-u2a] What a provider row and the model choice may say. Only fixed words: the server never sends a provider's own error text.
// The status check never refreshes a token, so a stored login is only "saved": only a confirmed test proves it works.
import { providerFacts, TEST_MARK_OLD_MS } from "../../../src/shared/providers.ts";
import { nowMs } from "../clock.ts";
import type { TeamRole } from "../../../src/shared/team.ts";
import type { TeamPreset } from "../../../src/shared/teampresets.ts";
import type { SetupProviderRow, SetupTestKind, SetupTestMark, SetupTestWord } from "../../../src/shared/setup.ts";

const GOES: Record<NonNullable<SetupProviderRow["address"]>, string> = { this_computer: "your server on this computer", network: "the server on your network", public: "that server on the internet" };
/** The facts table speaks of pi's own and its extension providers; a custom or local server under any id is not in it [lc130-u3b]. */
const factsOf = (row: Pick<SetupProviderRow, "id" | "kind">) => (row.kind === "builtin" || row.kind === "extension" ? providerFacts(row.id) : undefined);

export function billingText(row: Pick<SetupProviderRow, "id" | "kind" | "login">): string {
  const f = factsOf(row);
  if (f === undefined || f.billing === "unknown") return "Billing not known";
  if (f.billing === "subscription") return "Uses your plan";
  // [lc130-u3e] a "subscription" login is not a covered bill everywhere: only OpenAI's is a plan
  if (row.id === "openai") return row.login === "subscription" ? "Uses your plan" : row.login === "key" ? "Billed per use" : "Usually billed per use";
  if (row.id === "anthropic" && row.login === "subscription") return "Billed per use as extra usage, not from your Claude plan"; // pi's own warning
  return "Billed per use";
}

export function destinationText(row: Pick<SetupProviderRow, "id" | "kind" | "name" | "address" | "ownBaseUrl">): string {
  if (row.ownBaseUrl === true) return "Prompts and code for some or all of its models go to an address set in pi's models.json.";
  if (row.kind === "endpoint" || row.kind === "custom") return `Prompts and code go to ${row.address === undefined ? "the server set up for this provider" : GOES[row.address]}.`;
  const f = factsOf(row);
  return f?.signIn === "program" ? `Prompts and code go where the ${f.program} program sends them.` : `Prompts and code go to ${f?.name ?? row.name}.`;
}

const newest = (row: SetupProviderRow): SetupTestMark | undefined => (row.tools !== undefined && row.tools.at >= (row.reply?.at ?? 0) ? row.tools : row.reply);

export function loginText(row: SetupProviderRow): string {
  const login = row.login ?? "unknown";
  if (login !== "none" && newest(row)?.word === "login") return "The last test was refused: sign in, then test again";
  if (row.kind === "endpoint") return ""; // many need no login: nothing to say until a test is refused [lc130-u2f]
  if (row.kind === "custom" && login === "key") return "Set up in pi";
  if (row.kind !== "builtin") return "Login not verified";
  return login === "key" ? "Login saved (API key)" : login === "subscription" ? "Login saved (subscription)" : login === "none" ? "No login saved" : "Login not verified";
}

export function listedText(row: SetupProviderRow): string {
  const n = row.listed;
  return n === undefined || n === null ? "Model list not read" : n === 0 ? "No models listed" : `${n} model${n === 1 ? "" : "s"} listed`;
}

const FAILED: Record<Exclude<SetupTestWord, "ok">, string> = {
  no_answer: "No answer in 60 s: check the provider, then test again",
  login: "Login refused: sign in again",
  model_missing: "Model not found: choose another model",
  offline: "Not reachable: check that the provider runs and the network",
  no_tools: "No tool call: choose a model with tool support",
  rate_limited: "Rate limit reached: wait, then test again",
  no_credit: "No credit left: add credit or choose another provider",
  failed: "Failed: try this model in pi to see why",
};

export function markText(mark: SetupTestMark | undefined, kind: SetupTestKind, now: number = nowMs()): string {
  if (mark === undefined) return "Not verified";
  const word = mark.word !== "ok" ? FAILED[mark.word]
    : `${kind === "tools" ? "Tool call worked" : "Answered"}${mark.ms === undefined ? "" : ` in ${(mark.ms / 1000).toFixed(1)} s`}`;
  return `${word} · ${mark.model} · ${new Date(mark.at).toLocaleString()}${now - mark.at > TEST_MARK_OLD_MS ? " · Old result: test again" : ""}`;
}

const COST = "It is a real request: it counts against your plan or costs a very small amount.";
/** `extensions` (the row's `loadsExtensions`): the reply test runs with what the owner installed in pi; a tool test is never offered there. */
export const confirmText = (model: string, kind: SetupTestKind, extensions?: boolean): string =>
  kind === "tools" ? `Asks ${model} to call one harmless test tool in an empty folder. ${COST}`
    : `Sends one short message to ${model}. ${COST}${extensions === true ? " Pi loads your installed extensions for this test." : ""}`;

export const envKeyHelp = (id: string): string =>
  `A key for this provider is set only in an environment variable of Relay's service. Relay does not use it. To save it in pi, type /login ${id} in pi and paste the key.`;

export interface AffectedPreset { name: string; roles: string[] }

/** The saved presets whose open roles (no saved model) would start with another model than the role table's. `next` = undefined: the new model is not known. */
export function affectedPresets(presets: readonly TeamPreset[], catalog: readonly TeamRole[] | undefined, lead: string | undefined, next: string | undefined): AffectedPreset[] {
  const table = (key: string): string | undefined => (key === "lead" ? lead : catalog?.find((r) => r.key === key)?.model);
  return presets.map((p) => ({
    name: p.name,
    roles: ["lead", ...p.roles].filter((k) => !(p.models !== undefined && Object.hasOwn(p.models, k)) && (next === undefined || table(k) !== next)),
  })).filter((p) => p.roles.length > 0);
}
