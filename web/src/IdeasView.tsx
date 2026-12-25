// The Ideas view of one session: the list the agents and the owner keep (ideas view spec). Item texts and notes are DATA: every one is a text node inside an element with dir="auto",
// never an attribute, never markup. One write per session is in flight at a time (ideas.ts): while it is, every action button is disabled and the status line says so.
import { useEffect, useState } from "preact/hooks";
import { IDEA_PRIORITIES, IDEA_STATUSES, IDEA_TASK_RE, IDEA_TEXT_MAX, IDEA_TITLE_MAX, normalizeIdeaText, type Idea, type IdeaPriority } from "../../src/shared/ideas.ts";
import { leadPaneOf } from "../../src/shared/teamnames.ts";
import { appendDraft, draftOf, setDraft } from "./composer.ts";
import { IdeaDialog } from "./IdeaDialog.tsx";
import { dropIdea, ideaLists, ideaStateText, ideaStatus, SAFETY_MS, setIdeaMeta, setIdeaNote, setIdeaStatus, setIdeaText } from "./ideas.ts";
import { discussDraft, draftState, editOutcome, filterIdeas, groupIdeas, provenance, taskFacts, taskHref, type EditField, type IdeaFilter } from "./ideasview.ts";
import { OwnerAvatar } from "./OwnerAvatar.tsx";
import { queueAnswer } from "./queueview.ts";
import { goToAgent } from "./room/openagent.ts";
import { personasOf } from "./room/roomview.ts";
import { connection, trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { MissionEditor } from "./work/MissionEditor.tsx";
import { OBJECTIVE_MAX, TITLE_MAX } from "./work/missionlogic.ts";
import { openAssign, submitWork, workWrites } from "./work/workclient.ts";
import { writeText } from "./work/workmap.ts";
import { missionsHref } from "./route.ts";
import { members } from "./members.ts";
import "./ideas.css";

const PRIORITY_TEXT: Record<IdeaPriority, string> = { high: "High", normal: "Normal", low: "Low" };
const NO_FILTER: IdeaFilter = { query: "", priority: "", from: "" };
const when = (ms: number): string => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const FIELD: Record<EditField, { label: string; max: number; ok(v: string): boolean }> = {
  text: { label: "Idea text", max: IDEA_TEXT_MAX, ok: (v) => draftState(v).ok },
  title: { label: "Idea title", max: IDEA_TITLE_MAX, ok: (v) => v.trim() === "" || normalizeIdeaText(v, IDEA_TITLE_MAX) !== undefined },
  task: { label: "Task id", max: 60, ok: (v) => v.trim() === "" || IDEA_TASK_RE.test(v.trim()) },
};

let missionForms = 0; // one intent per opened editor, like the Missions page
const cut = (s: string, max: number): string => Array.from(s).slice(0, max).join("");
/** What the mission editor starts with: the idea's title (else its first line) and its text. */
const missionFrom = (i: Idea) => ({ title: cut(i.title ?? i.text.split("\n")[0]!, TITLE_MAX), objective: cut(i.text, OBJECTIVE_MAX) });

export function IdeasView({ session }: { session: string }) {
  useSignal(members); // names [lc94]
  const list = useSignal(ideaLists).get(session);
  const st = useSignal(ideaStatus).get(session);
  const up = useSignal(connection) === "up";
  const busy = st?.kind === "saving";
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | undefined>();
  const [editing, setEditing] = useState<{ id: string; field: EditField; text: string; sent?: true } | undefined>(); // `sent`: the save is out, the editor stays open until a push shows the value
  const [removing, setRemoving] = useState<string | undefined>();
  const [showDone, setShowDone] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [filter, setFilter] = useState<IdeaFilter>(NO_FILTER);
  const [toMission, setToMission] = useState<{ idea: Idea; intent: string }>(); // "Turn into mission" [lc98-f8 R109]
  const write = useSignal(workWrites).get(toMission?.intent ?? "");
  const [made, setMade] = useState(false);
  useEffect(() => { if (write?.phase === "ok") { setToMission(undefined); setMade(true); } }, [write?.phase]);
  useEffect(() => { setAdding(false); setOpenId(undefined); setEditing(undefined); setRemoving(undefined); setShowDone(false); setShowArchived(false); setFilter(NO_FILTER); setToMission(undefined); setMade(false); }, [session]);
  const tree = useSignal(trees).get(session);
  const qa = useSignal(queueAnswer); // read only: the Shell owns the loop
  const assignments = qa?.session === session ? qa.a.assignments : undefined;
  const lead = leadPaneOf(tree, session);
  const leadName = lead !== undefined && tree !== undefined ? personasOf(tree).get(lead)?.name ?? "the lead" : undefined;

  useEffect(() => {
    if (editing?.sent !== true) return;
    const o = editOutcome(list?.items ?? [], editing.id, editing.text, st, editing.field);
    if (o === "close") setEditing(undefined);
    else if (o === "keep") setEditing({ id: editing.id, field: editing.field, text: editing.text }); // refused: the text stays
  }, [editing, st, list]);
  useEffect(() => { // no confirming push and no error: unlock the editor, the text stays
    if (editing?.sent !== true) return;
    const t = setTimeout(() => setEditing({ id: editing.id, field: editing.field, text: editing.text }), SAFETY_MS);
    return () => clearTimeout(t);
  }, [editing?.sent]);

  const all = list?.items ?? [];
  const filtering = filter.query.trim() !== "" || filter.priority !== "" || filter.from !== "";
  const matches = filterIdeas(all, filter);
  const groups = groupIdeas(matches, list?.doneTotal ?? 0);
  const loadedDone = all.filter((i) => i.status === "done" && i.archived !== true).length;
  const save = (i: Idea, field: EditField, value: string) => {
    const sent = field === "text" ? setIdeaText(session, i.id, value) : setIdeaMeta(session, i.id, field === "title" ? { title: value } : { task: value });
    if (sent) setEditing({ id: i.id, field, text: value, sent: true });
  };
  const discuss = (i: Idea) => {
    if (lead === undefined) return;
    const have = draftOf(session, lead).text;
    const line = discussDraft(i);
    if (!have.includes(line)) setDraft(session, lead, appendDraft(have, line)); // a draft only: nothing is sent
    goToAgent(session, lead, false);
  };
  const toggle = (id: string) => { setOpenId(openId === id ? undefined : id); setEditing(undefined); setRemoving(undefined); };

  const row = (i: Idea) => (
    <li key={i.id} class="idea-row" data-testid="idea-row" data-id={i.id}>
      <button type="button" class="idea-head" aria-expanded={openId === i.id ? "true" : "false"} onClick={() => toggle(i.id)}>
        <span class="idea-row-top">
          <span class="idea-state" data-status={i.status} data-testid={`idea-state-${i.status}`}><span class="idea-state-dot" aria-hidden="true" />{i.status}</span>
          {i.priority !== undefined && <span class="idea-priority" data-priority={i.priority}>{PRIORITY_TEXT[i.priority]} priority</span>}
          <span class="idea-meta">{i.kind} · {i.by === "web" && <OwnerAvatar size={20} />}{provenance(i.by)}</span>
        </span>
        {i.title !== undefined && <span class="idea-title" dir="auto">{i.title}</span>}
        <span class="idea-text" dir="auto">{i.text}</span>
        {i.note !== undefined && i.note !== "" && <span class="idea-note" dir="auto">{i.note}</span>}
        {i.task !== undefined && (
          <span class="idea-task">
            <span>Task <bdi>{i.task}</bdi></span>
            {taskFacts(i.task, assignments).map((f) => <bdi key={f} class="idea-fact">{f}</bdi>)}
          </span>
        )}
        <span class="idea-when">Updated {when(i.updatedAt)}</span>
      </button>
      {taskHref(session, i.task) !== undefined && <a class="idea-open-task" data-testid="idea-open-task" href={taskHref(session, i.task)}>Open the assignment</a>}
      {openId === i.id && (
        <div class="idea-detail">
          <div class="idea-statuses" role="group" aria-label="Status">
            {IDEA_STATUSES.map((s) => (
              <button type="button" class="idea-status-chip" data-status={s} data-testid={`idea-status-${s}`} aria-pressed={i.status === s ? "true" : "false"} disabled={busy} onClick={() => { if (i.status !== s) setIdeaStatus(session, i.id, s); }}>{s}</button>
            ))}
          </div>
          <div class="idea-statuses" role="group" aria-label="Priority">
            {(["", ...IDEA_PRIORITIES] as const).map((p) => (
              <button key={p} type="button" class="idea-kind-chip" data-testid={`idea-priority-${p || "none"}`} aria-pressed={(i.priority ?? "") === p ? "true" : "false"} disabled={busy} onClick={() => { if ((i.priority ?? "") !== p) setIdeaMeta(session, i.id, { priority: p }); }}>{p === "" ? "No priority" : PRIORITY_TEXT[p]}</button>
            ))}
          </div>
          {editing?.id === i.id ? (
            <>
              {editing.field === "text" ? (
                <textarea
                  class="idea-textarea" data-testid="idea-edit-text" aria-label={FIELD.text.label} rows={4} autocomplete="off" value={editing.text} readOnly={editing.sent === true}
                  onInput={(e) => setEditing({ id: i.id, field: "text", text: (e.currentTarget as HTMLTextAreaElement).value })}
                />
              ) : (
                <input
                  class="idea-input" data-testid="idea-edit-field" aria-label={FIELD[editing.field].label} maxLength={FIELD[editing.field].max} autocomplete="off" value={editing.text} readOnly={editing.sent === true}
                  onInput={(e) => setEditing({ id: i.id, field: editing.field, text: (e.currentTarget as HTMLInputElement).value })}
                />
              )}
              {editing.field === "text" && <p class="idea-counter">{draftState(editing.text).n} / {IDEA_TEXT_MAX}</p>}
              {editing.field === "task" && !FIELD.task.ok(editing.text) && <p class="error" role="alert">Task id: letters, digits, dot, dash, underscore.</p>}
              <div class="idea-actions">
                <button type="button" class="idea-action" data-testid="idea-edit-cancel" onClick={() => setEditing(undefined)}>Cancel</button>
                <button type="button" class="idea-action primary" data-testid="idea-edit-save" disabled={busy || editing.sent === true || !FIELD[editing.field].ok(editing.text)} onClick={() => save(i, editing.field, editing.text)}>Save</button>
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
              {lead !== undefined && <button type="button" class="idea-action primary" data-testid="idea-discuss" onClick={() => discuss(i)}>Discuss with <bdi>{leadName}</bdi></button>}
              <button type="button" class="idea-action" data-testid="idea-assign" onClick={() => openAssign(session, { text: i.text, ...(i.title !== undefined ? { title: i.title } : {}), idea: i.id })}>Turn into assignment</button>
              <button type="button" class="idea-action" data-testid="idea-mission" onClick={() => { setMade(false); setToMission({ idea: i, intent: `idea-mission:${++missionForms}` }); }}>Turn into mission</button>
              <button type="button" class="idea-action" data-testid="idea-edit" disabled={busy} onClick={() => setEditing({ id: i.id, field: "text", text: i.text })}>Edit text</button>
              <button type="button" class="idea-action" data-testid="idea-edit-title" disabled={busy} onClick={() => setEditing({ id: i.id, field: "title", text: i.title ?? "" })}>{i.title === undefined ? "Add title" : "Edit title"}</button>
              <button type="button" class="idea-action" data-testid="idea-link-task" disabled={busy} onClick={() => setEditing({ id: i.id, field: "task", text: i.task ?? "" })}>{i.task === undefined ? "Link task" : "Change task"}</button>
              <button type="button" class="idea-action" data-testid="idea-archive" disabled={busy} onClick={() => setIdeaMeta(session, i.id, { archived: i.archived !== true })}>{i.archived === true ? "Unarchive" : "Archive"}</button>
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
      {all.length > 0 && (
        <div class="ideas-tools">
          <input type="search" class="idea-input" data-testid="ideas-search" aria-label="Search ideas" placeholder="Search ideas" value={filter.query} onInput={(e) => setFilter({ ...filter, query: (e.currentTarget as HTMLInputElement).value })} />
          <select class="idea-input" data-testid="ideas-priority" aria-label="Priority filter" value={filter.priority} onChange={(e) => setFilter({ ...filter, priority: (e.currentTarget as HTMLSelectElement).value as IdeaFilter["priority"] })}>
            <option value="">Any priority</option>
            {IDEA_PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_TEXT[p]} priority</option>)}
          </select>
          <select class="idea-input" data-testid="ideas-origin" aria-label="Last changed by" value={filter.from} onChange={(e) => setFilter({ ...filter, from: (e.currentTarget as HTMLSelectElement).value as IdeaFilter["from"] })}>
            <option value="">Changed by anyone</option>
            <option value="you">Changed by you</option>
            <option value="agent">Changed by agents</option>
          </select>
        </div>
      )}
      {filtering && <p class="hint" role="status">{matches.length === 0 ? "No idea matches." : `${matches.length} of ${all.length} loaded ${all.length === 1 ? "idea" : "ideas"}.`}{(list?.doneTotal ?? 0) > loadedDone ? " Older done ideas are not loaded and not searched." : ""}</p>}
      {made && <p class="hint" role="status" data-testid="idea-mission-made">Mission created from the idea. <a href={missionsHref(session)}>Open Missions</a></p>}
      {stateText !== undefined && <p class="banner" role="alert">{stateText}</p>}
      {list !== undefined && list.skipped > 0 && <p class="hint">{list.skipped} damaged {list.skipped === 1 ? "line was" : "lines were"} skipped.</p>}
      {list === undefined ? <><p class="empty" role="status">Loading ideas…</p><div class="page-skel" aria-hidden="true" /><div class="page-skel" aria-hidden="true" /><div class="page-skel" aria-hidden="true" /></> : list.items.length === 0 && stateText === undefined && <p class="empty">No ideas yet. Tap + Add.</p>}
      {group("▶ Doing", groups.doing)}
      {group("Planned", groups.planned)}
      {group("Open", groups.open)}
      {(filtering ? groups.done.length > 0 : groups.done.length > 0 || groups.doneTotal > 0) && (
        <section class="ideas-group">
          <h3><button type="button" class="idea-head" data-testid="ideas-done" aria-expanded={showDone || filtering ? "true" : "false"} onClick={() => setShowDone(!showDone)}>Done ({filtering ? groups.done.length : groups.doneTotal})</button></h3>
          {(showDone || filtering) && (
            <>
              <ul class="ideas-list">{groups.done.map(row)}</ul>
              {!filtering && groups.doneTotal > groups.done.length && <p class="hint">Showing the newest {groups.done.length} of {groups.doneTotal}.</p>}
            </>
          )}
        </section>
      )}
      {groups.archived.length > 0 && (
        <section class="ideas-group">
          <h3><button type="button" class="idea-head" data-testid="ideas-archived" aria-expanded={showArchived || filtering ? "true" : "false"} onClick={() => setShowArchived(!showArchived)}>Archived ({groups.archived.length})</button></h3>
          {(showArchived || filtering) && <ul class="ideas-list">{groups.archived.map(row)}</ul>}
        </section>
      )}
      {adding && <IdeaDialog session={session} onClose={() => setAdding(false)} />}
      {toMission !== undefined && (
        <MissionEditor initial={missionFrom(toMission.idea)} busy={write?.phase === "sending"} {...(writeText(write) !== undefined ? { error: writeText(write)! } : {})}
          onClose={() => setToMission(undefined)}
          onSubmit={(d) => submitWork(toMission.intent, { t: "mission.create", session, title: d.title!, objective: d.objective!, ...(d.criteria !== undefined ? { criteria: d.criteria } : {}), ideas: [toMission.idea.id] })} />
      )}
    </div>
  );
}
