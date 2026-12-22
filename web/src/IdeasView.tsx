// The Ideas view of one session: the list the agents and the owner keep (ideas view spec). Item texts and notes are DATA: every one is a text node inside an element with dir="auto",
// never an attribute, never markup. One write per session is in flight at a time (ideas.ts): while it is, every action button is disabled and the status line says so.
import { useEffect, useState } from "preact/hooks";
import { IDEA_STATUSES, IDEA_TEXT_MAX, type Idea } from "../../src/shared/ideas.ts";
import { IdeaDialog } from "./IdeaDialog.tsx";
import { dropIdea, ideaLists, ideaStateText, ideaStatus, SAFETY_MS, setIdeaNote, setIdeaStatus, setIdeaText } from "./ideas.ts";
import { draftState, editOutcome, groupIdeas, provenance } from "./ideasview.ts";
import { connection } from "./store.ts";
import { useSignal } from "./useSignal.ts";

export function IdeasView({ session }: { session: string }) {
  const list = useSignal(ideaLists).get(session);
  const st = useSignal(ideaStatus).get(session);
  const up = useSignal(connection) === "up";
  const busy = st?.kind === "saving";
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | undefined>();
  const [editing, setEditing] = useState<{ id: string; text: string; sent?: true } | undefined>(); // `sent`: the save is out, the editor stays open until a push shows the text
  const [removing, setRemoving] = useState<string | undefined>();
  const [showDone, setShowDone] = useState(false);
  useEffect(() => { setAdding(false); setOpenId(undefined); setEditing(undefined); setRemoving(undefined); setShowDone(false); }, [session]);

  useEffect(() => {
    if (editing?.sent !== true) return;
    const o = editOutcome(list?.items ?? [], editing.id, editing.text, st);
    if (o === "close") setEditing(undefined);
    else if (o === "keep") setEditing({ id: editing.id, text: editing.text }); // refused: the text stays
  }, [editing, st, list]);
  useEffect(() => { // no confirming push and no error: unlock the editor, the text stays
    if (editing?.sent !== true) return;
    const t = setTimeout(() => setEditing({ id: editing.id, text: editing.text }), SAFETY_MS);
    return () => clearTimeout(t);
  }, [editing?.sent]);

  const groups = groupIdeas(list?.items ?? [], list?.doneTotal ?? 0);
  const toggle = (id: string) => { setOpenId(openId === id ? undefined : id); setEditing(undefined); setRemoving(undefined); };

  const row = (i: Idea) => (
    <li key={i.id} class="idea-row" data-testid="idea-row" data-id={i.id}>
      <button type="button" class="idea-head" aria-expanded={openId === i.id ? "true" : "false"} onClick={() => toggle(i.id)}>
        <span class="idea-row-top">
          <span class="idea-state" data-status={i.status} data-testid={`idea-state-${i.status}`}><span class="idea-state-dot" aria-hidden="true" />{i.status}</span>
          <span class="idea-meta">{i.kind} · {provenance(i.by)}</span>
        </span>
        <span class="idea-text" dir="auto">{i.text}</span>
        {i.note !== undefined && i.note !== "" && <span class="idea-note" dir="auto">{i.note}</span>}
      </button>
      {openId === i.id && (
        <div class="idea-detail">
          <div class="idea-statuses" role="group" aria-label="Status">
            {IDEA_STATUSES.map((s) => (
              <button type="button" class="idea-status-chip" data-status={s} data-testid={`idea-status-${s}`} aria-pressed={i.status === s ? "true" : "false"} disabled={busy} onClick={() => { if (i.status !== s) setIdeaStatus(session, i.id, s); }}>{s}</button>
            ))}
          </div>
          {editing?.id === i.id ? (
            <>
              <textarea
                class="idea-textarea" data-testid="idea-edit-text" aria-label="Idea text" rows={4} autocomplete="off" value={editing.text} readOnly={editing.sent === true}
                onInput={(e) => setEditing({ id: i.id, text: (e.currentTarget as HTMLTextAreaElement).value })}
              />
              <p class="idea-counter">{draftState(editing.text).n} / {IDEA_TEXT_MAX}</p>
              <div class="idea-actions">
                <button type="button" class="idea-action" data-testid="idea-edit-cancel" onClick={() => setEditing(undefined)}>Cancel</button>
                <button type="button" class="idea-action primary" data-testid="idea-edit-save" disabled={busy || editing.sent === true || !draftState(editing.text).ok} onClick={() => { if (setIdeaText(session, i.id, editing.text)) setEditing({ id: i.id, text: editing.text, sent: true }); }}>Save</button>
              </div>
            </>
          ) : removing === i.id ? (
            <div class="idea-actions" role="group" aria-label="Remove this item?">
              <span class="idea-ask">Remove this item?</span>
              <button type="button" class="idea-action" data-testid="idea-remove-cancel" onClick={() => setRemoving(undefined)}>Keep</button>
              <button type="button" class="idea-action danger" data-testid="idea-remove-confirm" disabled={busy} onClick={() => { if (dropIdea(session, i.id)) { setRemoving(undefined); setOpenId(undefined); } }}>Remove</button>
            </div>
          ) : (
            <div class="idea-actions">
              <button type="button" class="idea-action" data-testid="idea-edit" disabled={busy} onClick={() => setEditing({ id: i.id, text: i.text })}>Edit text</button>
              {i.note !== undefined && i.note !== "" && <button type="button" class="idea-action" data-testid="idea-note-clear" disabled={busy} onClick={() => setIdeaNote(session, i.id, "")}>Clear note</button>}
              <button type="button" class="idea-action" data-testid="idea-remove" disabled={busy} onClick={() => setRemoving(i.id)}>Remove</button>
            </div>
          )}
        </div>
      )}
    </li>
  );
  const group = (title: string, items: Idea[]) => items.length === 0 ? null : (
    <section class="ideas-group"><h3>{title}</h3><ul class="ideas-list">{items.map(row)}</ul></section>
  );
  const stateText = list !== undefined ? ideaStateText(list.state) : undefined;

  return (
    <div class="main-area ideas-view" data-testid="ideas-view">
      <div class="ideas-head">
        <h2>Ideas<span> · {session}</span></h2>
        <button type="button" class="primary" data-testid="ideas-add" onClick={() => setAdding(true)}>+ Add</button>
      </div>
      <p class="ideas-status" data-testid="ideas-status" role="status">{st?.kind === "saving" ? "Saving…" : st?.kind === "error" ? st.text : !up ? "Not connected." : ""}</p>
      {stateText !== undefined && <p class="banner" role="alert">{stateText}</p>}
      {list !== undefined && list.skipped > 0 && <p class="hint">{list.skipped} damaged {list.skipped === 1 ? "line was" : "lines were"} skipped.</p>}
      {list === undefined ? <><p class="empty" role="status">Loading ideas…</p><div class="page-skel" aria-hidden="true" /><div class="page-skel" aria-hidden="true" /><div class="page-skel" aria-hidden="true" /></> : list.items.length === 0 && stateText === undefined && <p class="empty">No ideas yet. Tap + Add.</p>}
      {group("▶ Doing", groups.doing)}
      {group("Planned", groups.planned)}
      {group("Open", groups.open)}
      {(groups.done.length > 0 || groups.doneTotal > 0) && (
        <section class="ideas-group">
          <h3><button type="button" class="idea-head" data-testid="ideas-done" aria-expanded={showDone ? "true" : "false"} onClick={() => setShowDone(!showDone)}>Done ({groups.doneTotal})</button></h3>
          {showDone && (
            <>
              <ul class="ideas-list">{groups.done.map(row)}</ul>
              {groups.doneTotal > groups.done.length && <p class="hint">Showing the newest {groups.done.length} of {groups.doneTotal}.</p>}
            </>
          )}
        </section>
      )}
      {adding && <IdeaDialog session={session} onClose={() => setAdding(false)} />}
    </div>
  );
}
