// [lc94-p12] Removing a member (RemoveDialog.tsx). The facts are read first and their hash goes with the confirm. Memory only; nothing is sent without a press.
import type { MemberCode, MembersState, MemberView } from "../../src/shared/membersview.ts";
import type { MemberFactsBody } from "../../src/shared/protocol.ts";
import { newOp } from "./memberadd.ts";
import { memberRemoveHooks, send, signal } from "./store.ts";
import { historyFor } from "./teamhistory.ts";

export type Facts = Extract<MemberFactsBody, { ok: true }>;
export type RemoveMode = "now" | "when_free";
export interface Removing {
  readonly session: string;
  readonly key: string;
  readonly instance: string;
  readonly check: "loading" | "ok" | "failed";
  readonly checkCode?: MemberCode;
  readonly facts?: Facts;
  /** The facts changed under the dialog: they were read again. */
  readonly refreshed?: true;
  /** `lost`: sent, but no answer can arrive any more. */
  readonly phase: "form" | "sending" | "lost" | "refused" | "done";
  readonly code?: MemberCode;
  readonly moveTo?: string;
  readonly sent?: { readonly op: string; readonly mode: RemoveMode; readonly moveTo?: string; readonly facts: string };
}
export const removing = signal<Removing | undefined>(undefined);

/** What can be done, from the facts alone. */
export interface Offer { free: boolean; now: boolean; move: boolean; whenFree: boolean; offline: boolean; reassign: readonly string[] }
export function offerOf(f: Facts): Offer {
  const offline = f.status === "gone", joining = f.status === "joining";
  const open = f.openAssignments.length > 0, queued = f.queuedBriefs.length > 0;
  // no pi running, or still joining: there is nothing to wait for, open work or not
  const owned = (f.ownerBriefs ?? 0) > 0; // the server neither moves the owner's briefs nor removes with them waiting
  const now = !owned && (offline || joining || ((f.status === "idle" || f.status === "done") && !open));
  const free = now && !open && !queued;
  return { free, now, move: now && queued, whenFree: !free && !offline && !joining, offline, reassign: f.openAssignments };
}
/** Who can take waiting briefs: what the server accepts. */
export const moveTargets = (s: MembersState | undefined, key: string): MemberView[] =>
  (s?.members ?? []).filter((m) => m.key !== key && m.state === "active" && m.foreign !== true && m.access === "write");
export const reassignLine = (task: string, name: string): string => `Please reassign ${task} from ${name}.`;

let retry: ReturnType<typeof setTimeout> | undefined;
let retried = false;
function ask(): void {
  const r = removing.get();
  if (r === undefined) return;
  if (!send({ t: "member.check", session: r.session, instance: r.instance, key: r.key })) removing.set({ ...r, check: "failed" });
}
function read(r: Removing): void {
  clearTimeout(retry);
  retry = undefined;
  retried = false;
  const { checkCode: _code, ...rest } = r;
  removing.set({ ...rest, check: "loading" });
  ask();
}
export function openRemove(session: string, key: string, instance: string): void {
  read({ session, key, instance, check: "loading", phase: "form" });
}
export function recheck(instance: string): void {
  const r = removing.get();
  if (r !== undefined) read({ ...r, instance });
}
export function setMoveTo(key: string | undefined): void {
  const r = removing.get();
  if (r === undefined || r.phase === "sending" || r.phase === "done") return;
  const { moveTo: _moveTo, ...rest } = r;
  removing.set(key === undefined ? rest : { ...rest, moveTo: key });
}
export function sendRemove(instance: string, mode: RemoveMode): void {
  const r = removing.get();
  if (r === undefined || r.check !== "ok" || r.facts === undefined || r.phase === "sending" || r.phase === "done") return;
  const offer = offerOf(r.facts);
  if (mode === "now" ? !offer.now || (offer.move && r.moveTo === undefined) : !offer.whenFree) return;
  const moveTo = mode === "now" && offer.move ? r.moveTo : undefined;
  const facts = r.facts.facts;
  // only an unanswered, unchanged request keeps its op (the server replays the answer of an old one)
  const same = r.phase === "lost" && r.sent?.mode === mode && r.sent.moveTo === moveTo && r.sent.facts === facts;
  const sent = { op: same ? r.sent!.op : newOp(), mode, facts, ...(moveTo !== undefined ? { moveTo } : {}) };
  const { code: _code, ...rest } = r;
  const next: Removing = { ...rest, instance, phase: "sending", sent };
  removing.set(next);
  if (!send({ t: "member.remove", session: r.session, instance, op: sent.op, key: r.key, facts, mode, ...(moveTo !== undefined ? { moveTo } : {}) })) removing.set({ ...next, phase: "lost" });
}
export function closeRemove(): "closed" | "busy" {
  if (removing.get()?.phase === "sending") return "busy";
  clearTimeout(retry);
  retry = undefined;
  removing.set(undefined);
  return "closed";
}

memberRemoveHooks.facts = (m) => {
  const r = removing.get();
  if (r === undefined || r.check !== "loading" || r.session !== m.session || r.key !== m.key) return;
  removing.set(m.ok ? { ...r, check: "ok", facts: m } : { ...r, check: "failed", checkCode: m.code });
};
memberRemoveHooks.result = (m) => {
  const r = removing.get();
  if (r === undefined || r.sent?.op !== m.op || r.phase === "done") return;
  if (m.ok) { removing.set({ ...r, phase: "done" }); return; }
  const code = m.code ?? "failed";
  if (code === "changed") read({ ...r, phase: "form", refreshed: true });
  else if (code === "working" || code === "open_work") read({ ...r, phase: "form", code });
  else removing.set({ ...r, phase: "refused", code });
};
memberRemoveHooks.error = (ref, code) => {
  const r = removing.get();
  if (r === undefined) return;
  if (ref !== "member.remove" && r.check === "loading") {
    if (code === "limit" && !retried) { retried = true; retry ??= setTimeout(() => { retry = undefined; ask(); }, 1000); return; } // the 4/s window: once more
    removing.set({ ...r, check: "failed" });
  } else if (ref !== "member.check" && r.phase === "sending") removing.set({ ...r, phase: "refused", code: code === "limit" ? "rate" : "failed" });
};
memberRemoveHooks.inFlight = () => removing.get()?.phase === "sending" || removing.get()?.check === "loading";
memberRemoveHooks.down = () => {
  const r = removing.get();
  if (r !== undefined) removing.set({ ...r, ...(r.check === "loading" ? { check: "failed" as const } : {}), ...(r.phase === "sending" ? { phase: "lost" as const } : {}) });
};
memberRemoveHooks.reset = () => { clearTimeout(retry); retry = undefined; retried = false; removing.set(undefined); historyFor.set(undefined); };
