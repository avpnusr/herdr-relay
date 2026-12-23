// The Add dialog of the Ideas view: ONE dialog on the .backdrop/.dialog pattern (a bottom sheet on a phone). The text is a controlled <textarea> value, it is deliberately not inside a
// form element (no form history, no accidental submit), and every message is a text node. It closes only when a push shows OUR item (a new id with the draft text): a push of another
// writer says nothing about the add. An error (or 5 s without an answer) keeps the text.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { IDEA_KINDS, IDEA_PRIORITIES, IDEA_TASK_RE, IDEA_TEXT_MAX, IDEA_TITLE_MAX, type IdeaKind, type IdeaPriority } from "../../src/shared/ideas.ts";
import { addIdea, ideaLists, ideaStatus, SAFETY_MS } from "./ideas.ts";
import { addOutcome, draftState } from "./ideasview.ts";
import { useSignal } from "./useSignal.ts";

export function IdeaDialog({ session, onClose }: { session: string; onClose(): void }) {
  const [kind, setKind] = useState<IdeaKind>("idea");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<IdeaPriority | "">("");
  const [task, setTask] = useState("");
  const [sent, setSent] = useState<{ before: Set<string> } | undefined>(); // the ids present when the add was sent
  const [lost, setLost] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const st = useSignal(ideaStatus).get(session);
  const list = useSignal(ideaLists).get(session);
  const d = draftState(text);
  const saving = st?.kind === "saving";
  const taskOk = task.trim() === "" || IDEA_TASK_RE.test(task.trim());
  const canAdd = d.ok && taskOk && !saving && sent === undefined;

  // a layout effect: it runs inside the tap that opened the dialog, which is what makes iOS open the keyboard and dictation work
  useLayoutEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    field.current?.focus();
    return () => { if (opener.current?.isConnected) opener.current.focus?.(); };
  }, []);
  useEffect(() => {
    if (sent === undefined) return;
    const o = addOutcome(sent.before, list?.items ?? [], text, st);
    if (o === "close") onClose();
    else if (o === "keep") setSent(undefined); // refused: the text stays, the fixed error text shows
  }, [sent, st, list]);
  useEffect(() => { // no push with our item and no error: the text stays and says so
    if (sent === undefined) return;
    const t = setTimeout(() => { setSent(undefined); setLost(true); }, SAFETY_MS);
    return () => clearTimeout(t);
  }, [sent]);

  const add = () => {
    if (!canAdd) return;
    const before = new Set((list?.items ?? []).map((i) => i.id));
    if (addIdea(session, kind, text, { title, task, ...(priority !== "" ? { priority } : {}) })) { setLost(false); setSent({ before }); }
  };
  return (
    <div class="backdrop" onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }}>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="idea-title" data-testid="idea-dialog">
        <h2 id="idea-title">Add an idea</h2>
        <div class="idea-kinds" role="group" aria-label="Kind">
          {IDEA_KINDS.map((k) => (
            <button type="button" class="idea-kind-chip" data-testid={`idea-kind-${k}`} aria-pressed={kind === k ? "true" : "false"} onClick={() => setKind(k)}>{k}</button>
          ))}
        </div>
        <textarea
          ref={field} class="idea-textarea" data-testid="idea-text" aria-label="Idea text" value={text} rows={4} autocomplete="off" autocapitalize="sentences" spellcheck={true}
          onInput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); if (!e.repeat) add(); } }}
        />
        <p class="idea-counter" data-testid="idea-counter" aria-live="polite">{d.n} / {IDEA_TEXT_MAX}</p>
        <input class="idea-input" data-testid="idea-title" aria-label="Title (optional)" placeholder="Title (optional)" maxLength={IDEA_TITLE_MAX} autocomplete="off" value={title} onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)} />
        <div class="idea-extra">
          <select class="idea-input" data-testid="idea-priority" aria-label="Priority" value={priority} onChange={(e) => setPriority((e.currentTarget as HTMLSelectElement).value as IdeaPriority | "")}>
            <option value="">No priority</option>
            {IDEA_PRIORITIES.map((p) => <option key={p} value={p}>{p} priority</option>)}
          </select>
          <input class="idea-input" data-testid="idea-task" aria-label="Task id (optional)" placeholder="Task id (optional)" maxLength={60} autocomplete="off" autocapitalize="off" spellcheck={false} aria-invalid={!taskOk} value={task} onInput={(e) => setTask((e.currentTarget as HTMLInputElement).value)} />
        </div>
        {!taskOk && <p class="error" role="alert">Task id: letters, digits, dot, dash, underscore.</p>}
        {sent !== undefined && <p class="hint" role="status">Saving…</p>}
        {lost && sent === undefined && <p class="error" role="alert" data-testid="idea-error">Not confirmed</p>}
        {st?.kind === "error" && sent === undefined && <p class="error" role="alert" data-testid="idea-error">{st.text}</p>}
        <div class="dialog-actions">
          <button type="button" data-testid="idea-cancel" onClick={onClose}>Cancel</button>
          <button type="button" class="primary" data-testid="idea-add" disabled={!canAdd} onClick={add}>Add</button>
        </div>
      </div>
    </div>
  );
}
