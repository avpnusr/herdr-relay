// The inline tab rename field (tab rename spec): ONE field slot, memory only (no browser storage), cleared in resetOnLogout. The draft is seeded ONCE from the tree's label and is never
// bound to the tree again (a tree push must not overwrite what the owner types). A submit sets `saving` BEFORE the message goes out; every doubt about delivery ends in `unconfirmed`
// (a rename is idempotent: the owner may just press Save again). The label travels only in the one `tab.rename` request.
import type { ClientMsg, ErrorCode } from "../../src/shared/protocol.ts";
import { labelChars, normalizeTabLabel, RENAME_NEEDS_FROM, TAB_LABEL_MAX, tabRef } from "../../src/shared/tablabel.ts";
import { send, signal, tabHooks, trees, type Signal } from "./store.ts";

export type RenameStatus = "editing" | "saving" | "failed" | "unconfirmed";
export interface RenameField { session: string; tab: string; instance: string; seed: string; draft: string; status: RenameStatus; reason?: string }

export const RENAME_TIMEOUT_MS = 12_000;
const NOTICE_MS = 6000;
export const TAB_CHANGED = "The tab changed, not renamed.";
export const UNCONFIRMED_RENAME = "Not confirmed: check the tab";

export const renameField: Signal<RenameField | undefined> = signal<RenameField | undefined>(undefined);
/** Why a field was closed by itself (its tab vanished or changed); shown briefly. */
export const renameNotice: Signal<string | undefined> = signal<string | undefined>(undefined);

let timer: ReturnType<typeof setTimeout> | undefined;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
const stopTimer = (): void => { clearTimeout(timer); timer = undefined; };
const unref = (t: ReturnType<typeof setTimeout>): void => { (t as { unref?(): void }).unref?.(); };

/** The tab as the current tree has it, or undefined when its session has no real tree or the tab is gone. */
function currentTab(session: string, tab: string): { instance: string; label: string } | undefined {
  const t = trees.get().get(session);
  if (t === undefined || t.instance === "") return undefined;
  for (const w of t.workspaces) for (const x of w.tabs) if (x.tabId === tab) return { instance: t.instance, label: x.label };
  return undefined;
}

const patch = (p: Partial<RenameField>): void => { const f = renameField.get(); if (f !== undefined) renameField.set({ ...f, ...p }); };
const closeField = (): void => { stopTimer(); renameField.set(undefined); };

function notify(text: string): void {
  clearTimeout(noticeTimer);
  renameNotice.set(text);
  noticeTimer = setTimeout(() => { noticeTimer = undefined; renameNotice.set(undefined); }, NOTICE_MS);
  unref(noticeTimer);
}

export function openRename(session: string, tab: string): void {
  const f = renameField.get();
  if (f !== undefined && f.session === session && f.tab === tab) return; // a double click opens one field
  const cur = currentTab(session, tab);
  if (cur === undefined) return;
  stopTimer();
  clearTimeout(noticeTimer);
  renameNotice.set(undefined);
  renameField.set({ session, tab, instance: cur.instance, seed: cur.label, draft: cur.label, status: "editing" });
}

export function setRenameDraft(text: string): void {
  const f = renameField.get();
  if (f === undefined || f.status === "saving") return;
  renameField.set({ ...f, draft: text, status: "editing", reason: undefined }); // typing after a failure or an unconfirmed send starts over
}

export function cancelRename(): void { closeField(); }

export function renameView(draft: string): { saveDisabled: boolean; problem?: string; count: string } {
  const n = normalizeTabLabel(draft);
  const problem = n.ok ? undefined : n.why === "empty" ? "Enter a name." : n.why === "too_long" ? `At most ${TAB_LABEL_MAX} characters.` : "That text has an invalid character.";
  return { saveDisabled: !n.ok, ...(problem !== undefined ? { problem } : {}), count: `${labelChars(draft)} / ${TAB_LABEL_MAX}` };
}

export function renameReason(code: ErrorCode): string {
  switch (code) {
    case "not_found": return TAB_CHANGED;
    case "exists": return "Another tab in this session already has that name.";
    case "bad_request": return "That name is not allowed.";
    case "limit": return "Too many renames. Wait a moment.";
    default: return "herdr could not rename it.";
  }
}

const unconfirm = (): void => { stopTimer(); patch({ status: "unconfirmed", reason: UNCONFIRMED_RENAME }); };

/** Save: the state is `saving` before the request goes out; one rename in flight client-wide. */
export function submitRename(): void {
  const f = renameField.get();
  if (f === undefined || f.status === "saving") return;
  if (f.draft === f.seed) { closeField(); return; } // nothing to change
  const v = renameView(f.draft);
  if (v.saveDisabled) { patch({ status: "editing", reason: v.problem }); return; }
  const now = currentTab(f.session, f.tab);
  if (now === undefined) { patch({ status: "failed", reason: TAB_CHANGED }); return; }
  stopTimer();
  patch({ status: "saving", reason: undefined, instance: now.instance });
  const msg: ClientMsg = { t: "tab.rename", session: f.session, tab: f.tab, instance: now.instance, label: f.draft, ...(RENAME_NEEDS_FROM ? { from: f.seed } : {}) };
  if (!send(msg)) { patch({ status: "failed", reason: "Not connected." }); return; }
  timer = setTimeout(() => { timer = undefined; if (renameField.get()?.status === "saving") unconfirm(); }, RENAME_TIMEOUT_MS);
  unref(timer);
}

/** The route moved to another tab (or away): the field goes with it. */
export function closeRenameUnlessRoute(session: string | undefined, tab: string | undefined): void {
  const f = renameField.get();
  if (f !== undefined && (f.session !== session || f.tab !== tab)) closeField();
}

// The field's tab vanished from a real tree or the instance changed: close with a notice (a session whose tree is absent says nothing).
trees.subscribe(() => {
  const f = renameField.get();
  if (f === undefined) return;
  const t = trees.get().get(f.session);
  if (t === undefined || t.instance === "") return;
  const cur = currentTab(f.session, f.tab);
  if (cur === undefined || t.instance !== f.instance) { closeField(); notify(TAB_CHANGED); }
});

tabHooks.result = (m) => {
  const f = renameField.get();
  if (f === undefined || m.session !== f.session || m.tab !== f.tab) return;
  if (f.status === "saving" || f.status === "unconfirmed") closeField(); // also a late result after `unconfirmed`
};
tabHooks.error = (ref, code) => {
  const f = renameField.get();
  if (f === undefined || f.status !== "saving") return; // nothing in flight, or `unconfirmed` already: a late error says nothing new
  if (ref !== tabRef(f.session, f.tab) && ref !== "tab") return; // another tab's refusal is not ours
  stopTimer();
  // a bare `tab` ref means the request was refused as malformed: never delivered
  patch({ status: "failed", reason: ref === "tab" ? "The request was refused. Not renamed." : renameReason(code) });
};
tabHooks.down = () => { if (renameField.get()?.status === "saving") unconfirm(); };
tabHooks.reset = () => { stopTimer(); clearTimeout(noticeTimer); noticeTimer = undefined; renameField.set(undefined); renameNotice.set(undefined); };
