// [lc90 t9] Changing a running agent's model: one entry per pane, the answers parsed strictly, and the words of every state.
// Only model.applied (or the agent's own answer to model.get) says what the agent uses; a sent or pending target is never "current".
// Asked only when the owner acts: no polling. The one exception is a single model.get after "unconfirmed". No DOM.
import { LINK_THINKING, type LinkRef, type LinkThinking } from "../../src/shared/modellink.ts";
import type { ModelList } from "../../src/shared/models.ts";
import { MODEL_SWITCH_CODES, type ModelSwitchCode, type ServerMsg } from "../../src/shared/protocol.ts";
import { markerPending, type ThreadPending, type ThreadUsed } from "../../src/shared/teamfeed.ts";
import { feeds, patchFeedModel } from "./feedstore.ts";
import { modelChip } from "./room/modelview.ts";
import { modelHooks, send, signal, wireModelList } from "./store.ts";
import { patchThreadModel, threadKey, threads } from "./threadstore.ts";

export interface Target { session: string; pane: string; instance: string; gen: string }
export type When = "now" | "settled";
export interface ModelInfo { list: ModelList; current: LinkRef | null; busy: boolean; tokens: number | null }
export type Outcome =
  | { kind: "applied"; to: LinkRef; thinking?: LinkThinking } // `thinking` only when it changed
  | { kind: "cancelled"; stays?: LinkRef }
  | { kind: "failed"; code: ModelSwitchCode; stays?: LinkRef; now?: LinkRef; to?: LinkRef } // `to`: the refused request, said beside a change that still waits
  | { kind: "checked"; current: LinkRef | null };
export interface SwitchState {
  target: Target;
  asking?: true;
  /** why the last model.get failed */
  code?: ModelSwitchCode;
  info?: ModelInfo;
  /** when `info` arrived */
  at?: number;
  thinking?: LinkThinking;
  requested?: { id: string; from: LinkRef; to: LinkRef };
  pending?: { id: string; to: LinkRef; from?: LinkRef };
  cancelling?: true;
  cancelFailed?: ModelSwitchCode;
  outcome?: Outcome;
}

/** What the agent itself last said it uses; no record, only what an open drawer may show [lc90]. */
export const answeredModel = (s: SwitchState | undefined): LinkRef | undefined =>
  s?.info?.current ?? (s?.outcome?.kind === "applied" ? s.outcome.to : s?.outcome?.kind === "failed" ? s.outcome.now : undefined);

/** Always replaced by a NEW Map, never mutated in place. */
export const switches = signal<ReadonlyMap<string, SwitchState>>(new Map());
/** The last confirmed change, for the toast. */
export const modelApplied = signal<{ session: string; pane: string; to: LinkRef } | undefined>(undefined);

export const CODE_TEXT: Record<ModelSwitchCode, string> = {
  no_auth: "pi has no sign-in for that provider.",
  unknown: "pi does not know that model.",
  changed: "The model was changed in the meantime.",
  failed: "That did not work.",
  cancelled: "The change was cancelled.",
  replaced: "A newer change replaced this one.",
  unconfirmed: "No answer from the agent. Which model it uses is not known.",
  lost: "The agent closed before the change was made.",
  not_loaded: "This agent has not loaded model switching. Run the Relay installer, then restart the agent, or type /reload in its terminal when it is idle.",
  not_pi: "Only pi agents can change their model here.",
  container: "Models can't be changed in a container session.",
  gone: "This agent is no longer there.",
  limit: "Asked too often. Try again in a moment.",
};

const keyOf = (session: string, pane: string): string => `${session}/${pane}`; // a session name has no "/"
export const switchOf = (m: ReadonlyMap<string, SwitchState>, session: string, pane: string, gen: string | undefined): SwitchState | undefined => {
  const s = m.get(keyOf(session, pane));
  return s !== undefined && s.target.gen === gen ? s : undefined; // another agent in the same pane starts from nothing
};

function put(key: string, e: SwitchState | undefined): void {
  const next = new Map(switches.get());
  if (e === undefined) next.delete(key); else next.set(key, e);
  switches.set(next);
}
/** An entry without fields that are undefined, so "has nothing to show" stays testable. */
const tidy = (e: SwitchState): SwitchState => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as unknown as SwitchState;
const update = (key: string, patch: { [K in keyof SwitchState]?: SwitchState[K] | undefined }): void => {
  const e = switches.get().get(key);
  if (e !== undefined) put(key, tidy({ ...e, ...patch } as SwitchState));
};

export function askModel(t: Target): void {
  const key = keyOf(t.session, t.pane);
  const old = switches.get().get(key);
  const e: SwitchState = old !== undefined && old.target.gen === t.gen ? { ...old, target: t } : { target: t };
  if (e.asking === true) return;
  delete e.code;
  if (send({ t: "model.get", ...t })) e.asking = true; else e.code = "failed";
  put(key, e);
}

/** The drawer asks on open only when it has to [lc90-t18]: no model known (none reported or recorded), or a waiting change whose id (for Cancel) is not known here. */
export const wantsModelOnOpen = (s: SwitchState | undefined, used: LinkRef | undefined, feedPending: ThreadPending | undefined): boolean =>
  used === undefined || (feedPending !== undefined && !same(used, feedPending) && s?.pending === undefined);

/** The picker: an answer or failure younger than a second is used as it is (the server takes one model.get a second).
 *  Not "limit": that refusal says nothing about the agent, and the drawer's own silent ask on open can draw it. */
export function askForPicker(t: Target): void {
  const e = switchOf(switches.get(), t.session, t.pane, t.gen);
  const known = e?.info !== undefined || (e?.code !== undefined && e.code !== "limit");
  if (!known || Date.now() - (e.at ?? 0) >= 1000) askModel(t);
}

/** The drawer left this agent: a late model.state is ignored and the list is dropped. Changes that were sent and failures keep their state; a confirmation does not (it would go stale). */
export function dropAsk(session: string, pane: string): void {
  const key = keyOf(session, pane);
  const e = switches.get().get(key);
  if (e === undefined) return;
  const { asking: _a, info: _i, code: _c, ...rest } = e;
  if (rest.outcome !== undefined && rest.outcome.kind !== "failed") delete rest.outcome;
  put(key, rest.requested === undefined && rest.pending === undefined && rest.outcome === undefined ? undefined : rest);
}

let seq = 0;
export function setModel(t: Target, to: LinkRef, when: When): void {
  const key = keyOf(t.session, t.pane);
  const e = switchOf(switches.get(), t.session, t.pane, t.gen);
  const from = e?.info?.current;
  if (e === undefined || from === undefined || from === null || e.requested !== undefined) return;
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++seq}`; // no randomUUID: the page may be plain http
  const sent = send({ t: "model.set", ...t, id, from, to, when });
  update(key, sent ? { requested: { id, from, to }, outcome: undefined, cancelFailed: undefined } : { outcome: { kind: "failed", code: "failed", stays: from } });
}

export function cancelSwitch(t: Target): void {
  const e = switchOf(switches.get(), t.session, t.pane, t.gen);
  if (e?.pending === undefined || e.cancelling === true) return;
  if (send({ t: "model.cancel", ...t, id: e.pending.id })) update(keyOf(t.session, t.pane), { cancelling: true, cancelFailed: undefined });
  else update(keyOf(t.session, t.pane), { cancelFailed: "failed" });
}

export const dismissOutcome = (session: string, pane: string): void => update(keyOf(session, pane), { outcome: undefined });

export interface SwitchLine { state: "requested" | "pending" | "confirmed" | "failed" | "unknown"; text: string; cancel?: true; dismiss?: true }
const same = (a: LinkRef | undefined, b: LinkRef | undefined): boolean => a !== undefined && b !== undefined && a.provider === b.provider && a.model === b.model;
export const shortModel = (r: LinkRef): string => modelChip(r.model).short;

/** The feed's form of a pending change; `undefined` for a name the feed cannot carry. */
const carried = (to: LinkRef, at: number): ThreadPending | undefined => markerPending({ provider: to.provider, model: to.model, at });

/** The drawer's one status line. `feedPending` and `used` are what the server recorded (they survive a reload). */
export function switchLine(s: SwitchState | undefined, feedPending: ThreadPending | undefined, used: ThreadUsed | undefined, name: string): SwitchLine | undefined {
  const current = s?.info?.current ?? used;
  const uses = current === undefined || current === null ? "" : `${name} uses ${shortModel(current)}. `;
  if (s?.requested !== undefined) return { state: "requested", text: `Asking ${name} to change to ${shortModel(s.requested.to)}…` };
  const o = s?.outcome;
  // The feed says whether a change still waits (answers only reach the connection that asked); the store adds the id for Cancel.
  const waiting = feedPending !== undefined && !same(used, feedPending) ? feedPending : undefined;
  const own = s?.pending !== undefined && !same(used, s.pending.to) ? s.pending : undefined;
  if (own !== undefined && (carried(own.to, 0) === undefined || same(own.to, waiting))) {
    const refused = o?.kind !== "failed" || o.to === undefined ? ""
      : ` ${o.code === "unconfirmed" || o.code === "lost" ? `About the change to ${shortModel(o.to)}:` : `The change to ${shortModel(o.to)} was not made:`} ${CODE_TEXT[o.code]}`;
    const failed = s!.cancelFailed === undefined ? "" : ` Could not cancel: ${CODE_TEXT[s!.cancelFailed]}`;
    return { state: "pending", text: `${uses}Changes to ${shortModel(own.to)} after this task.${refused}${s!.cancelling === true ? " Cancelling…" : failed}`,
      ...(s!.cancelling === true ? {} : { cancel: true as const }), ...(refused !== "" ? { dismiss: true as const } : {}) };
  }
  if (o !== undefined) {
    const stays = (r: LinkRef | undefined): string => (r === undefined ? "" : ` ${name} stays on ${shortModel(r)}.`);
    if (o.kind === "applied") return { state: "confirmed", text: `${name} now uses ${shortModel(o.to)}.${o.thinking !== undefined ? ` Thinking level is now ${o.thinking}.` : ""}`, dismiss: true };
    if (o.kind === "cancelled") return { state: "confirmed", text: `${CODE_TEXT.cancelled}${stays(o.stays)}`, dismiss: true };
    if (o.kind === "checked") return o.current === null
      ? { state: "unknown", text: `Checked: ${name} has no model selected.`, dismiss: true }
      : { state: "confirmed", text: `Checked: ${name} uses ${shortModel(o.current)}.`, dismiss: true };
    const unknown = o.code === "unconfirmed" || o.code === "lost";
    // beside another change that was waiting, what the agent is on may have moved since: not said
    const extra = o.code === "unconfirmed" && s!.asking === true ? " Checking…" : s!.pending !== undefined ? "" : o.now !== undefined ? ` ${name} now uses ${shortModel(o.now)}.` : stays(o.stays);
    return { state: unknown ? "unknown" : "failed", text: `${CODE_TEXT[o.code]}${extra}`, dismiss: true };
  }
  return waiting !== undefined ? { state: "pending", text: `${uses}Changes to ${shortModel(waiting)} after this task.` } : undefined;
}

/** The toast for a confirmed change; none where the open drawer of that agent already says the sentence [lc90-t14]. */
export function appliedToast(a: { session: string; pane: string; to: LinkRef }, name: string, openPane: string | undefined): string | undefined {
  const text = `${name} now uses ${shortModel(a.to)}.`;
  return a.pane === openPane && switchLine(switches.get().get(`${a.session}/${a.pane}`), undefined, undefined, name)?.text.startsWith(text) === true ? undefined : text;
}

// ---- the server's answers: hostile until checked --------------------------------------------------------------------------------
const UNSAFE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}⠀]/u; // the server's ref rule (shared/modellink.ts)
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && !UNSAFE.test(v);
const ref = (v: unknown): LinkRef | undefined => {
  if (typeof v !== "object" || v === null) return undefined;
  const { provider, model } = v as Record<string, unknown>;
  return text(provider, 40) && !provider.includes("/") && text(model, 200) ? { provider, model } : undefined;
};
const thinkingOf = (v: unknown): LinkThinking | undefined => ((LINK_THINKING as readonly unknown[]).includes(v) ? (v as LinkThinking) : undefined);
const codeOf = (v: unknown): ModelSwitchCode => ((MODEL_SWITCH_CODES as readonly unknown[]).includes(v) ? (v as ModelSwitchCode) : "failed");
const pendingOf = (v: unknown): { id: string; to: LinkRef } | undefined => {
  if (typeof v !== "object" || v === null) return undefined;
  const { id, to } = v as Record<string, unknown>;
  const r = ref(to);
  return text(id, 64) && r !== undefined ? { id, to: r } : undefined;
};

function onState(key: string, e: SwitchState, m: Extract<ServerMsg, { t: "model.state" }>): void {
  if (e.asking !== true) return; // nobody waits: the drawer has moved on
  const list = wireModelList(m);
  const current = m.current === null ? null : ref(m.current);
  const thinking = thinkingOf(m.thinking);
  const tokens = m.tokens;
  const pending = m.pending === undefined ? undefined : pendingOf(m.pending);
  if (list === undefined || current === undefined || thinking === undefined || typeof m.busy !== "boolean"
    || !(tokens === null || (Number.isSafeInteger(tokens) && tokens >= 0)) || (m.pending !== undefined && pending === undefined)) {
    update(key, { asking: undefined, info: undefined, code: "failed" });
    return;
  }
  const check = e.outcome?.kind === "failed" && e.outcome.code === "unconfirmed";
  update(key, {
    asking: undefined, code: undefined, info: { list, current, busy: m.busy, tokens }, at: Date.now(), thinking, pending, cancelling: undefined,
    ...(check ? { outcome: pending === undefined ? { kind: "checked" as const, current } : undefined } : {}),
  });
  const { session, pane } = e.target;
  if (check && current !== null) used(session, pane, current);
  patchFeedModel(session, pane, { pending: pending === undefined ? undefined : carried(pending.to, m.pending!.at) });
}

/** The agent confirmed its model: every view of this pane follows at once (a fallback note of the quota guard is over). */
function used(session: string, pane: string, model: LinkRef): void {
  // [w8869b8f8] Set until a reply; a model a reply already proved stays as recorded (the answer to a check)
  const old = threads.get().get(threadKey(session, pane))?.used ?? feeds.get().get(session)?.models?.find((m) => m.pane === pane)?.used;
  const next: ThreadUsed = old !== undefined && same(old, model) ? old : { ...model, set: true };
  patchFeedModel(session, pane, { used: next, home: undefined, pending: undefined });
  patchThreadModel(session, pane, next);
}

modelHooks.answer = (m) => {
  if (typeof m.session !== "string" || typeof m.pane !== "string") return;
  const key = keyOf(m.session, m.pane);
  const e = switches.get().get(key);
  if (e === undefined) return;
  if (m.t === "model.state") return onState(key, e, m);
  if (m.t === "model.failed" && m.op === "get") {
    if (e.asking === true) update(key, { asking: undefined, info: undefined, code: codeOf(m.code), at: Date.now() });
    return;
  }
  const sent = e.requested?.id === m.id ? e.requested : undefined;
  const held = e.pending?.id === m.id ? e.pending : undefined;
  if (sent === undefined && held === undefined) return; // not a change we wait for
  if (m.t === "model.pending") {
    const to = ref(m.to) ?? sent?.to;
    if (sent === undefined || to === undefined) return;
    update(key, { requested: undefined, pending: { id: sent.id, to, from: sent.from } });
    patchFeedModel(m.session, m.pane, { pending: carried(to, m.at) });
    return;
  }
  // only what this answer is about ends: the old pending switch's answer leaves a newer request alone, and the other way round
  const done = { ...(sent !== undefined ? { requested: undefined } : {}), ...(held !== undefined ? { pending: undefined, cancelling: undefined, cancelFailed: undefined } : {}) };
  const from = sent?.from ?? held?.from ?? e.info?.current ?? undefined;
  const other = e.pending !== undefined && held === undefined; // another change still waits: its mark in the feed stays
  const asked = sent === undefined ? {} : { to: sent.to };
  if (m.t === "model.applied") {
    const current = ref(m.current);
    if (current === undefined) return unconfirmed(key, e, done, asked);
    const thinking = thinkingOf(m.thinking);
    const changed = thinking !== undefined && e.thinking !== undefined && thinking !== e.thinking;
    update(key, { ...done, ...(thinking !== undefined ? { thinking } : {}), ...(e.info !== undefined ? { info: { ...e.info, current } } : {}), outcome: { kind: "applied", to: current, ...(changed ? { thinking } : {}) } });
    used(m.session, m.pane, current);
    modelApplied.set({ session: m.session, pane: m.pane, to: current });
    return;
  }
  if (m.t === "model.cancelled") {
    update(key, { ...done, outcome: { kind: "cancelled", ...(from !== undefined ? { stays: from } : {}) } });
    patchFeedModel(m.session, m.pane, { pending: undefined });
    return;
  }
  if (m.t !== "model.failed") return;
  const code = codeOf(m.code);
  if (m.op === "cancel") {
    if (held === undefined) return;
    if (code !== "changed" && code !== "lost" && code !== "gone") return update(key, { cancelling: undefined, cancelFailed: code });
    update(key, { ...done, outcome: { kind: "failed", code } }); // there is nothing left to cancel
    patchFeedModel(m.session, m.pane, { pending: undefined });
    if (code === "changed") askModel(e.target);
    return;
  }
  if (code === "unconfirmed") return unconfirmed(key, e, done, asked);
  if (code === "replaced" && sent === undefined && e.requested !== undefined) return update(key, done); // the newer request is what the owner sees
  const current = ref(m.current);
  // what the agent is on: said only where the code means the change was not made and nothing else moved it
  const stays = code === "changed" || code === "replaced" || code === "lost" || code === "gone" ? undefined : current ?? from;
  update(key, { ...done, ...(current !== undefined && e.info !== undefined ? { info: { ...e.info, current } } : {}),
    outcome: code === "cancelled" ? { kind: "cancelled", ...(stays !== undefined ? { stays } : {}) } : { kind: "failed", code, ...asked, ...(stays !== undefined ? { stays } : {}), ...(code === "changed" && current !== undefined ? { now: current } : {}) } });
  if (!other) patchFeedModel(m.session, m.pane, { pending: undefined });
};

/** Unclear end: claim nothing, ask the agent once. */
function unconfirmed(key: string, e: SwitchState, done: object, asked: { to?: LinkRef }): void {
  update(key, { ...done, info: undefined, outcome: { kind: "failed", code: "unconfirmed", ...asked } });
  askModel(e.target);
}

modelHooks.error = (errorRef: string) => {
  for (const [key, e] of switches.get()) {
    if (errorRef !== "model" && errorRef !== `model:${key}`) continue;
    if (e.asking === true) update(key, { asking: undefined, code: "failed" });
    else if (e.requested !== undefined) update(key, { requested: undefined, outcome: { kind: "failed", code: "failed", stays: e.requested.from, to: e.requested.to } });
    else if (e.cancelling === true) update(key, { cancelling: undefined, cancelFailed: "failed" });
  }
};
modelHooks.down = () => {
  for (const [key, e] of switches.get()) {
    update(key, {
      ...(e.asking === true ? { asking: undefined, code: "failed" as const } : {}),
      ...(e.requested !== undefined ? { requested: undefined, outcome: { kind: "failed" as const, code: "unconfirmed" as const, to: e.requested.to } } : {}),
      ...(e.pending !== undefined && carried(e.pending.to, 0) === undefined ? { pending: undefined } : {}), // the store is its only source: it ends with the connection
      cancelling: undefined,
    });
  }
};
modelHooks.reset = () => { if (switches.get().size > 0) switches.set(new Map()); modelApplied.set(undefined); };
