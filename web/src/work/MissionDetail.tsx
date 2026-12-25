// One mission [lc98-f2a]: screenshot 02 (Milo's briefing, one aligned assignment list), then the objective, the criteria and the team.
// Props in, callbacks out: no ws, no store. Every string may be herdr or agent text.
import "./work.css";
import { useEffect, useRef, useState } from "preact/hooks";
import type { MissionState } from "../../../src/shared/work.ts";
import { Icon } from "../room/Icon.tsx";
import { Button } from "../ui/Button.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { AssignmentRow, Decisions, type RowCallbacks } from "./AssignmentRow.tsx";
import { WorkDialog } from "./dialog.tsx";
import { STATE_TAGS, STATUS_TAGS, barTotal, costText, firstDecision, openWorkOf, progressText, reviewHrefOf } from "./missionlogic.ts";
import { Box, FaceImg, Hero, PageHead, ProgressTrack, StatusTag, WorkPage } from "./parts.tsx";
import type { LinkChoice, MissionDetailView } from "./types.ts";

export interface MissionDetailProps extends RowCallbacks {
  team: string;
  missionsHref: string;
  mission: MissionDetailView;
  /** A write is under way: the actions are off. */
  busy?: boolean;
  /** The fixed text of the last refusal. */
  error?: string;
  /** What became of an answer that was sent. */
  note?: string;
  /** Completion was refused (`open_work`): what the server named. */
  refused?: readonly string[];
  /** The row to show expanded at first. */
  openRow?: string;
  /** What `onLink` can add, asked for with `onLinkOpen`: absent = no answer yet. */
  linkable?: readonly LinkChoice[];
  onLinkOpen?(): void;
  /** Links or unlinks an existing assignment; absent = not offered. */
  onLink?(assignment: string, on: boolean): void;
  onAdd(): void;
  onEdit(): void;
  onState(to: MissionState, criteria?: string[]): void;
}

function CompleteDialog({ criteria, open, refused, busy, error, onConfirm, onClose }: {
  criteria: readonly string[]; open: readonly string[]; refused: readonly string[] | undefined; busy: boolean; error: string | undefined; onConfirm(met: string[]): void; onClose(): void;
}) {
  const [met, setMet] = useState<readonly number[]>([]); // never pre-ticked: it is the owner's statement
  const blocking = refused !== undefined && refused.length > 0 ? refused : open;
  return (
    <WorkDialog title="Complete mission" testid="mission-complete-dialog" onEscape={onClose} footer={
      <>
        {error !== undefined && <p class="w-bad" role="alert" dir="auto">{error}</p>}
        <div class="w-foot">
          <Button data-testid="mission-complete-cancel" onClick={onClose}>Cancel</Button>
          <Button variant="primary" data-testid="mission-complete-confirm" disabled={busy || open.length > 0} onClick={() => onConfirm(criteria.filter((_, i) => met.includes(i)))}>{busy ? "Completing…" : "Complete mission"}</Button>
        </div>
      </>
    }>
      {blocking.length > 0 && (
        <div class="w-bad" role="alert" data-testid="mission-open-work">
          <p>Open work must be approved, closed or cancelled first:</p>
          <ul>{blocking.map((t, i) => <li key={i} dir="auto">{t}</li>)}</ul>
        </div>
      )}
      {criteria.length === 0 ? <p class="w-note">This mission has no success criteria.</p> : (
        <fieldset class="w-criteria">
          <legend>Tick what you find met. This is your statement and is stored with the completion.</legend>
          {criteria.map((c, i) => (
            <label key={i} class="w-check">
              <input type="checkbox" data-testid="mission-criterion" checked={met.includes(i)} onChange={(e) => setMet((e.currentTarget as HTMLInputElement).checked ? [...met, i] : met.filter((x) => x !== i))} />
              <span dir="auto">{c}</span>
            </label>
          ))}
        </fieldset>
      )}
    </WorkDialog>
  );
}

function LinkDialog({ choices, onPick, onClose }: { choices: readonly LinkChoice[] | undefined; onPick(c: LinkChoice): void; onClose(): void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = (choices ?? []).filter((c) => `${c.title}\n${c.member.name}`.toLowerCase().includes(q));
  return (
    <WorkDialog title="Link an assignment" testid="mission-link-dialog" onEscape={onClose} footer={<div class="w-foot"><Button data-testid="mission-link-cancel" onClick={onClose}>Cancel</Button></div>}>
      <label class="w-field">
        Search by title or member
        <input type="search" data-testid="mission-link-search" autocomplete="off" value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
      </label>
      {choices === undefined ? <p class="w-note" role="status">Loading assignments…</p> : shown.length === 0 ? <p class="w-note">No assignment to link.</p> : (
        <ul class="w-parts">
          {shown.map((c) => (
            <li key={c.id}>
              <button type="button" class="w-pick w-link" data-testid="mission-link-choice" onClick={() => onPick(c)}>
                <FaceImg face={{ file: c.member.avatar }} size="sm" />
                <span><b dir="auto">{c.title}</b><small dir="auto">{c.member.name}</small></span>
                <StatusTag tone={STATE_TAGS[c.state].tone}>{STATE_TAGS[c.state].label}</StatusTag>
              </button>
            </li>
          ))}
        </ul>
      )}
    </WorkDialog>
  );
}

export function MissionDetail({ team, missionsHref, mission: m, busy = false, error, note, refused, openRow, onAdd, onEdit, onState, onAction, onAnswer, onMessageLead, onUsage, session, linkable, onLinkOpen, onLink }: MissionDetailProps) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(openRow === undefined ? [] : [openRow]));
  const [menu, setMenu] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [linking, setLinking] = useState(false);
  const [goTo, setGoTo] = useState<string>();
  const [usage, setUsage] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const within = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const active = m.status === "active" || m.status === "needs_attention";
  const tag = STATUS_TAGS[m.status];
  const decision = firstDecision(m.assignments);
  const review = reviewHrefOf(m.assignments);
  const allDone = active && m.progress.incomplete !== true && m.progress.total > 0 && m.progress.completed === m.progress.total;
  const inRows = new Set(m.assignments.flatMap((r) => r.decisions.map((d) => d.id)));
  const asks = (m.asks ?? []).filter((a) => a.answered === undefined || !inRows.has(a.id)); // rows start closed: a waiting question must be seen
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  useEffect(() => { if (usage) onUsage?.(m.id); }, [usage]);
  useEffect(() => { if (!active) { setCompleting(false); setLinking(false); } }, [active]);
  useEffect(() => {
    if (goTo === undefined) return;
    const row = [...(list.current?.querySelectorAll<HTMLElement>('[data-testid="mission-row"]') ?? [])].find((r) => r.dataset.id === goTo);
    const target = row?.querySelector<HTMLElement>('[data-testid="mission-answer"], [data-testid="mission-answer-own"]');
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
    setGoTo(undefined);
  }, [goTo]);
  // the menu's button takes the focus first, so a dialog that opens can give it back
  const pick = (act: () => void) => () => { anchor.current?.focus(); setMenu(false); act(); };

  return (
    <WorkPage testid="mission-detail">
      <PageHead crumbs={[{ label: "Missions", href: missionsHref }, { label: team }]} title={m.title}>
        <div class="w-head-acts">
          <StatusTag tone={tag.tone}>{tag.label}</StatusTag>
          <Button size="sm" data-testid="mission-message" onClick={() => onMessageLead()}><Icon name="chat" /><span dir="auto">Message {m.lead.name}</span></Button>
          <span ref={within}>
            <button type="button" class="ui-ibtn" ref={anchor} aria-label="Mission actions" title="Mission actions" aria-haspopup="menu" aria-expanded={menu ? "true" : "false"} data-testid="mission-actions" disabled={busy} onClick={() => setMenu(!menu)}>
              <Icon name="more" />
            </button>
            {menu && (
              <Menu id="w-mission-menu" label="Mission actions" anchor={anchor} within={within} onClose={() => setMenu(false)}>
                {active && <MenuItem data-testid="mission-edit" onClick={pick(onEdit)}>Edit mission</MenuItem>}
                {active && onLink !== undefined && <MenuItem data-testid="mission-link" onClick={pick(() => { setLinking(true); onLinkOpen?.(); })}>Link an assignment</MenuItem>}
                {active && <MenuItem data-testid="mission-complete" onClick={pick(() => setCompleting(true))}>Complete mission</MenuItem>}
                {m.status === "completed" && <MenuItem data-testid="mission-reopen" onClick={pick(() => onState("active"))}>Reopen mission</MenuItem>}
                {m.status !== "archived" && <MenuItem data-testid="mission-archive" onClick={pick(() => onState("archived"))}>Archive mission</MenuItem>}
                {m.status === "archived" && <MenuItem data-testid="mission-unarchive" onClick={pick(() => onState("active"))}>Unarchive mission</MenuItem>}
              </Menu>
            )}
          </span>
        </div>
      </PageHead>
      {error !== undefined && !completing && <p class="w-bad w-said" role="alert" data-testid="mission-error" dir="auto">{error}</p>}
      {note !== undefined && <p class="w-note w-said" role="status" data-testid="mission-note" dir="auto">{note}</p>}

      <Hero face={{ file: m.lead.avatar }} title={`${m.lead.name} · Mission lead`} testid="mission-briefing">
        {m.briefing.records !== undefined && <p dir="auto">{m.briefing.records}</p>}
        {m.briefing.lead !== undefined && <p dir="auto">{m.briefing.lead}</p>}
        {m.briefing.lead === undefined && m.briefing.records === undefined ? <p>Nothing has been recorded yet.</p>
          : <small>{m.briefing.lead === undefined ? "From the team's records" : m.briefing.records === undefined ? `${m.lead.name}'s words` : `From the team's records, then ${m.lead.name}'s words`}</small>}
      </Hero>

      {asks.length > 0 && (
        <Box testid="mission-asks">
          <h3>Questions for you</h3>
          <Decisions items={asks} busy={busy} onAnswer={onAnswer} onMessageLead={onMessageLead} />
        </Box>
      )}

      <Box testid="mission-assignments">
        <div class="w-box-head"><h3>Assignments</h3><span class="w-note">{progressText(m.progress)}</span></div>
        <ProgressTrack done={m.progress.completed} total={barTotal(m.progress)} label="Mission progress" />
        {m.assignments.length === 0 ? <p class="w-state">No assignments yet.</p> : (
          <ul class="w-rows" ref={list}>
            {m.assignments.map((row) => (
              <AssignmentRow key={row.id} row={row} open={open.has(row.id)} onToggle={() => toggle(row.id)} busy={busy}
                onAction={onAction} onAnswer={onAnswer} onMessageLead={onMessageLead} {...(onUsage !== undefined ? { onUsage } : {})}
                {...(session !== undefined ? { session } : {})}
                {...(active && onLink !== undefined ? { onUnlink: (id: string) => onLink(id, false) } : {})} />
            ))}
          </ul>
        )}
        {allDone && (
          <p class="w-note" data-testid="mission-all-done" dir="auto">
            {m.wrapping === true ? `${m.progress.completed} of ${m.progress.total} done, ${m.lead.name} is putting the results together.` : "All work is done. Complete the mission when you are satisfied."}
          </p>
        )}
        {(active || review !== undefined) && (
          <footer class="w-foot w-split">
            {active && <Button data-testid="mission-add" onClick={onAdd}><Icon name="plus" />New assignment</Button>}
            {allDone && m.wrapping !== true && <Button variant="primary" data-testid="mission-complete-now" disabled={busy} onClick={() => setCompleting(true)}>Complete mission</Button>}
            {decision !== undefined && (
              <Button data-testid="mission-resolve" onClick={() => { setOpen((s) => new Set(s).add(decision)); setGoTo(decision); }}>Resolve decision</Button>
            )}
            {review !== undefined && <Button variant="primary" href={review} data-testid="mission-review">Review results<Icon name="arrow-right" /></Button>}
          </footer>
        )}
      </Box>

      <Box testid="mission-about">
        <h3>Objective</h3>
        <p class="w-text" dir="auto">{m.objective}</p>
        {m.criteria.length > 0 && (
          <>
            <h4 class="w-cap">Success criteria</h4>
            <ul class="w-lines">
              {m.criteria.map((c, i) => <li key={i} dir="auto">{c}{m.met?.includes(c) === true && <> <StatusTag tone="done">Met</StatusTag></>}</li>)}
            </ul>
          </>
        )}
      </Box>

      <Box testid="mission-people">
        <h3>Team</h3>
        <ul class="w-team">
          {[{ ...m.lead, role: "Mission lead", former: false }, ...m.participants].map((p, i) => (
            <li key={i}>
              <FaceImg face={{ file: p.avatar }} size="sm" />
              <span><b dir="auto">{p.name}</b><small dir="auto">{p.role}{p.former === true ? " · former member" : ""}</small></span>
            </li>
          ))}
        </ul>
        {onUsage !== undefined && (
          <details class="w-more" data-testid="mission-total-usage" onToggle={(e) => setUsage((e.currentTarget as HTMLDetailsElement).open)}>
            <summary>Usage and estimated cost</summary>
            <p class="w-note" role="status">{costText(m.usage)}</p>
          </details>
        )}
      </Box>

      {linking && active && onLink !== undefined && (
        <LinkDialog choices={linkable} onClose={() => setLinking(false)} onPick={(c) => { setLinking(false); onLink(c.id, true); }} />
      )}

      {completing && active && (
        <CompleteDialog criteria={m.criteria} open={openWorkOf(m.assignments)} refused={refused} busy={busy} error={error} onClose={() => setCompleting(false)}
          onConfirm={(met) => onState("completed", met)} />
      )}
    </WorkPage>
  );
}
