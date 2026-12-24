// [lc94-p11b] Role templates as the server offers them (lists without texts; one text on demand) and the two writes. Memory only.
import { parseTemplatesState, type TemplateBuiltinWhy, type TemplateCode, type TemplateFields, type TemplatePersonalWhy, type TemplatesState } from "../../src/shared/templates.ts";
import { send, signal, templatesHooks } from "./store.ts";

export const templates = signal<TemplatesState | undefined>(undefined);
/** True when the server does not know `templates.get` (older than this page). */
export const templatesUnsupported = signal(false);

/** `failed`: a save or delete that no result will name (refused before it was read, or the connection went). */
export type TemplateEvent =
  | { kind: "state"; state: TemplatesState }
  | { kind: "text"; id: string; text?: string; code?: TemplateCode }
  | { kind: "result"; ok: boolean; op?: string; id?: string; code?: TemplateCode }
  | { kind: "failed"; of: "save" | "delete" | "all"; why: "limit" | "bad" | "lost" }
  | { kind: "reset" };
const listeners: ((e: TemplateEvent) => void)[] = [];
export function onTemplates(fn: (e: TemplateEvent) => void): void { listeners.push(fn); }
const emit = (e: TemplateEvent): void => { for (const fn of listeners) fn(e); };

const wanted = new Set<string>(); // texts without an answer, oldest first
let asking = false; // templates.get without an answer
let writes = 0;
const retried = new Set<string>(); // refs already asked a second time
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function askState(): void { if (send({ t: "templates.get" })) asking = true; }
export function wantText(id: string): void {
  wanted.delete(id);
  wanted.add(id);
  send({ t: "template.text", id });
}
/** Sent when a dialog that shows templates opens, and on reconnect: also asks again for texts still open. */
export function requestTemplates(): void {
  retried.clear();
  askState();
  for (const id of wanted) send({ t: "template.text", id });
}
export function saveTemplate(op: string, template: TemplateFields, at?: { id: string; rev: number }): boolean {
  const ok = send({ t: "template.save", op, ...at, template });
  if (ok) writes++;
  return ok;
}
export function deleteTemplate(id: string, rev: number): boolean {
  const ok = send({ t: "template.delete", id, rev });
  if (ok) writes++;
  return ok;
}

/** A read the 4/s window refused: once more after a second, then give up. */
function again(ref: string, ask: () => void, giveUp: () => void): void {
  if (timers.has(ref)) return;
  if (retried.has(ref)) { giveUp(); return; }
  retried.add(ref);
  timers.set(ref, setTimeout(() => { timers.delete(ref); ask(); }, 1000));
}

templatesHooks.state = (m) => {
  const s = parseTemplatesState(m);
  if (s === null) return;
  asking = false;
  retried.delete("templates.get");
  templatesUnsupported.set(false);
  templates.set(s);
  emit({ kind: "state", state: s });
};
templatesHooks.text = (m) => {
  wanted.delete(m.id);
  retried.delete("template.text");
  emit(m.ok ? { kind: "text", id: m.id, text: m.text } : { kind: "text", id: m.id, code: m.code });
};
templatesHooks.result = (m) => {
  writes = Math.max(0, writes - 1);
  emit({ kind: "result", ok: m.ok, ...(m.op !== undefined ? { op: m.op } : {}), ...(m.id !== undefined ? { id: m.id } : {}), ...(m.code !== undefined ? { code: m.code } : {}) });
};
templatesHooks.error = (ref, code) => {
  if (ref === "templates.get") again(ref, askState, () => { asking = false; });
  else if (ref === "template.text") again(ref, () => {
    const newest = [...wanted].slice(-2); // the form and the editor want one each; older ones are stale
    wanted.clear();
    for (const id of newest) wantText(id);
  }, () => {
    const ids = [...wanted];
    wanted.clear();
    for (const id of ids) emit({ kind: "text", id, code: "failed" });
  });
  else if (ref !== undefined) {
    writes = Math.max(0, writes - 1);
    emit({ kind: "failed", of: ref === "template.delete" ? "delete" : "save", why: code === "limit" ? "limit" : "bad" });
  } else if (asking && templates.get() === undefined) { // a bare bad_request: an old server does not know templates.get
    asking = false;
    templatesUnsupported.set(true);
  } else if (writes > 0) {
    writes = 0;
    emit({ kind: "failed", of: "all", why: "bad" });
  }
};
templatesHooks.inFlight = () => asking || writes > 0;
templatesHooks.down = () => {
  asking = false;
  if (writes > 0) { writes = 0; emit({ kind: "failed", of: "all", why: "lost" }); }
};
templatesHooks.reset = () => {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  retried.clear();
  wanted.clear();
  asking = false;
  writes = 0;
  templates.set(undefined);
  templatesUnsupported.set(false);
  emit({ kind: "reset" });
};

export const TEMPLATE_CODE_TEXT: Record<TemplateCode | "limit" | "lost", string> = {
  off: "This template is not available on this server now.",
  bad: "The server did not accept the template.",
  full: "My templates is full (40). Delete one first.",
  changed: "The template was changed somewhere else. Open it again.",
  gone: "This template no longer exists.",
  corrupt: "The file of your saved templates on the server is damaged, so nothing was changed.",
  failed: "The server could not do it.",
  limit: "Too many requests. Try again in a moment.",
  lost: "No answer came back, so the result is unknown.",
};
export const BUILTINS_WHY_TEXT: Record<TemplateBuiltinWhy, string> = {
  off: "Built-in specialists are off: this server has no team setup folder (teamSetupDir).",
  dir: "Built-in specialists are not shown: the team setup folder did not pass the server's safety check.",
  script: "Built-in specialists are not shown: the team script did not pass the server's safety check.",
  lib: "Built-in specialists are not shown: the team script library did not pass the server's safety check.",
  templates: "Built-in specialists are not shown: the team templates did not pass the server's safety check.",
  persona: "Built-in specialists are not shown: a role file did not pass the server's safety check.",
  path: "Built-in specialists are not shown: the server's program path did not pass its safety check.",
  list: "No built-in specialists were found: the team setup on the server needs deploying.",
};
export const PERSONAL_WHY_TEXT: Record<TemplatePersonalWhy, string> = {
  corrupt: "Your saved templates could not be read: the file on the server is damaged. It was left as it is.",
  failed: "Your saved templates could not be read.",
};
