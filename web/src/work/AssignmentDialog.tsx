// The New assignment dialog [lc98-f1a]: screenshot 01 in the house dialog (inert background, focus back to the opener, a bottom sheet / full screen on a phone). Props in, onSubmit out:
// no ws, no store. It keeps every input while the caller is busy or reports an error; the caller closes it on success. Mount it inside `.shell` (lockBehind stops there).
// Fields that screenshot 01 does not show are optional ones and sit behind one disclosure.
import "./work.css";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../room/Icon.tsx";
import { lockBehind } from "../room/useModalLock.ts";
import { buttonClass } from "../ui/uiview.ts";
import { MISSION_NAME_MAX, draftOf, initialForm, isDirty, needsSteer, problemOf, receivesLine, reviewerOf, reviewersOf, shortAvailability, steerDraft, titleOf, tooBigFile, withFile, type AssignForm } from "./assignlogic.ts";
import { FaceImg } from "./parts.tsx";
import { SAMPLE_TASK } from "../team.ts";
import { safeTitle, type AssignmentDraft, type AssignmentInitial, type LeadChoice, type MemberChoice, type MissionChoice, type Priority, type Start } from "./types.ts";

export interface AssignmentDialogProps {
  members: readonly MemberChoice[];
  lead: LeadChoice;
  missions: readonly MissionChoice[];
  initial?: AssignmentInitial;
  /** A submit is under way: the button is off. */
  busy?: boolean;
  /** The fixed text of the last refusal. The input stays. */
  error?: string;
  /** Why nothing can be assigned at all (no team folder, container session). */
  blocked?: string;
  /** [lc115] Opened from a composer draft, which stays whatever happens here. */
  draft?: boolean;
  onSubmit(draft: AssignmentDraft): void;
  onClose(): void;
}

const value = (e: Event): string => (e.currentTarget as HTMLInputElement).value;
const checked = (e: Event): boolean => (e.currentTarget as HTMLInputElement).checked;

export function AssignmentDialog({ members, lead, missions, initial = {}, busy = false, error, blocked, draft = false, onSubmit, onClose }: AssignmentDialogProps) {
  const [f, setF] = useState<AssignForm>(() => initialForm(initial, members));
  const [ask, setAsk] = useState<"steer" | "discard" | undefined>();
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [more] = useState(() => initial.title !== undefined); // a mission alone keeps it closed: the breadcrumb names it
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string>();
  const [reading, setReading] = useState(false);
  // [w613e382e-f1] what a slow read must find as it left it. After a close there is nothing to guard: the form is this instance's own state.
  const now = useRef({ f, members, busy });
  now.current = { f, members, busy };
  const reason = blocked ?? problemOf(f, members, missions);
  // [w613e382e-f2] nothing goes out while a file is still being read
  const why = blocked === undefined && reading ? "Reading the file…" : reason;
  const patch = (p: Partial<AssignForm>) => { setAsk(undefined); setF((c) => ({ ...c, ...p })); };
  const picked = members.filter((m) => f.picked.includes(m.key));
  const reviewers = reviewersOf(f, members, lead);
  const missionName = f.mission === "new" ? f.missionName.trim() : missions.find((m) => m.id === f.mission)?.title;

  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    // on a touch screen the keyboard would cover the teammates
    root.current?.querySelector<HTMLElement>(matchMedia("(pointer: coarse)").matches ? '[role="dialog"]' : "textarea")?.focus();
    return () => {
      release?.();
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]'))?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => { // a control that was disabled or removed drops the focus to the body, where Escape no longer reaches the dialog
    const box = root.current!;
    if (ask !== undefined) box.querySelector<HTMLElement>('[data-testid="assign-back"]')?.focus();
    else if (!box.contains(document.activeElement)) box.querySelector<HTMLElement>('[role="dialog"]')?.focus();
  }, [ask, busy]);

  const close = () => { if (!busy && isDirty(f, initial, members)) setAsk("discard"); else onClose(); };
  const escape = () => { if (ask !== undefined) setAsk(undefined); else close(); };
  const submit = () => {
    if (busy || why !== undefined || ask !== undefined) return;
    if (needsSteer(f, lead)) setAsk("steer");
    else onSubmit(draftOf(f, members, lead));
  };
  const answer = (steer: boolean) => { setAsk(undefined); onSubmit(steerDraft(f, members, lead, steer)); };
  const toggle = (key: string) => patch({ picked: f.picked.includes(key) ? f.picked.filter((k) => k !== key) : [...f.picked, key] });

  const load = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ""; // so that picking the same file again is a change
    if (file === undefined || busy || reading) return;
    const big = tooBigFile(file.size);
    setFileError(big);
    if (big !== undefined) return;
    const was = now.current.f.text;
    setReading(true);
    setAsk((a) => (a === "steer" ? undefined : a)); // its two answers would send without the file
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const at = now.current;
      if (at.busy || at.f.text !== was) { setFileError("Nothing was loaded: the form changed while the file was read."); return; }
      const r = withFile(at.f, at.members, bytes);
      if ("error" in r) setFileError(r.error);
      else { setFileError(undefined); setF((c) => ({ ...c, text: r.text })); } // not patch: an open "Discard?" stays under the finger
    } catch { setFileError("The file could not be read."); }
    finally { setReading(false); }
  };

  return (
    <div class="backdrop" ref={root} onKeyDown={(e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); escape(); }
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.repeat) { e.preventDefault(); submit(); }
    }}>
      <div class="dialog w-dlg" role="dialog" aria-modal="true" aria-labelledby="w-assign-title" tabIndex={-1} data-testid="assign-dialog">
        <header class="w-dlg-head">
          {missionName !== undefined && missionName !== "" && <p class="w-cap" dir="auto">Missions / {missionName}</p>}
          <h2 id="w-assign-title">New assignment</h2>
        </header>

        <div class="w-dlg-body">
          <label class="w-field">
            What should the team accomplish?
            <textarea class="w-brief" rows={3} data-testid="assign-text" value={f.text} onInput={(e) => { setFileError(undefined); patch({ text: value(e) }); }} />
          </label>
          {/* read here, in the browser: nothing leaves before "Assign task" */}
          <button type="button" class={buttonClass("secondary", "sm", "w-load")} disabled={busy} onClick={() => picker.current?.click()}>Load a text file…</button>
          <input ref={picker} type="file" hidden accept=".md,.markdown,.txt,text/markdown,text/plain" data-testid="assign-file" disabled={busy} onChange={load} />
          {fileError !== undefined && <p class="w-bad" role="alert" data-testid="assign-file-error" dir="auto">{fileError}</p>}
          {initial.sample === true && f.text === "" && (
            // the button leaves with the empty text: the focus goes to what it filled
            <button type="button" data-testid="assign-sample" onClick={() => { patch({ text: SAMPLE_TASK }); root.current?.querySelector<HTMLElement>("textarea")?.focus(); }}>Use the sample task</button>
          )}

          <div class="w-field">
            <span id="w-assign-to">Assign to</span>
            <div class="w-methods" role="group" aria-labelledby="w-assign-to">
              <button type="button" class="w-pick" data-testid="assign-lead" aria-pressed={f.method === "lead" ? "true" : "false"} onClick={() => patch({ method: "lead" })}>
                <FaceImg face={{ file: lead.avatar }} />
                <span><b dir="auto">Let {lead.name} coordinate</b><small dir="auto">{lead.name} delegates the work</small></span>
              </button>
              <button type="button" class="w-pick" data-testid="assign-team" aria-pressed={f.method === "team" ? "true" : "false"} onClick={() => patch({ method: "team" })}>
                <Icon name="team" />
                <span><b>Choose teammates</b><small>Assign directly</small></span>
              </button>
            </div>
          </div>

          {f.method === "team" && (
            <>
              <div class="w-people" role="group" aria-label="Teammates">
                {members.map((m) => { const line = shortAvailability(m); return (
                  <button key={m.key} type="button" class="w-person" data-testid={`assign-member-${m.key}`} aria-pressed={f.picked.includes(m.key) ? "true" : "false"}
                    title={`${m.role} · ${m.disabled ?? m.availability}`} disabled={m.disabled !== undefined && !f.picked.includes(m.key)} onClick={() => toggle(m.key)}>
                    <FaceImg face={{ file: m.avatar }} />
                    <span>
                      <b dir="auto">{m.name}</b>
                      {line !== undefined && <small class="w-avail" dir="auto" aria-hidden="true">{line}</small>}
                      {m.note !== undefined && <small dir="auto">{m.note}</small>}
                      <span class="sr-only">, {m.role}, {m.disabled ?? m.availability}</span>
                    </span>
                  </button>
                ); })}
              </div>
              {members.length === 0 && blocked === undefined && <p class="w-note">This team has no teammates yet.</p>}
              {picked.length > 0 && (
                <details class="w-more" data-testid="assign-parts">
                  <summary>Say who does what (optional)</summary>
                  <div>
                    {picked.map((m) => (
                      <label key={m.key} class="w-field">
                        <span dir="auto">What should {m.name} do? (optional)</span>
                        <input type="text" data-testid={`assign-part-${m.key}`} autocomplete="off" value={f.parts[m.key] ?? ""} onInput={(e) => patch({ parts: { ...f.parts, [m.key]: value(e) } })} />
                      </label>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}

          <div class="w-pair">
            <label class="w-field">
              Priority
              <select data-testid="assign-priority" value={f.pri} onChange={(e) => patch({ pri: value(e) as Priority })}>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="low">Low</option>
              </select>
            </label>
            <label class="w-field">
              Start
              <select data-testid="assign-start" value={f.start} onChange={(e) => patch({ start: value(e) as Start })}>
                <option value="now">Immediately</option>
                <option value="free">When available</option>
              </select>
            </label>
          </div>

          <label class="w-check">
            <input type="checkbox" data-testid="assign-approval" checked={f.approval} onChange={(e) => patch({ approval: checked(e) })} />
            Require my approval before closing
          </label>

          <details class="w-more" open={more} data-testid="assign-more">
            <summary>Title, expected outcome, mission and more</summary>
            <div>
              <label class="w-field">
                Title (optional)
                <input type="text" data-testid="assign-title" autocomplete="off" maxLength={200} value={f.title ?? titleOf(f)}
                  onInput={(e) => patch({ title: value(e) })}
                  onBlur={() => { if (f.title !== undefined) { const t = safeTitle(f.title); patch({ title: t === "" ? undefined : t }); } }} />
              </label>
              <label class="w-field">
                Expected outcome (optional)
                <textarea rows={2} data-testid="assign-expect" value={f.expect} onInput={(e) => patch({ expect: value(e) })} />
              </label>
              <label class="w-field">
                Mission
                <select data-testid="assign-mission" value={f.mission} onChange={(e) => patch({ mission: value(e) })}>
                  <option value="">No mission</option>
                  {missions.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
                  <option value="new">New mission…</option>
                </select>
              </label>
              {f.mission === "new" && (
                <label class="w-field">
                  Name of the new mission
                  <input type="text" data-testid="assign-mission-name" autocomplete="off" maxLength={MISSION_NAME_MAX} value={f.missionName} onInput={(e) => patch({ missionName: value(e) })} />
                </label>
              )}
              <label class="w-field">
                Additional instructions (optional)
                <textarea rows={2} data-testid="assign-extra" value={f.extra} onInput={(e) => patch({ extra: value(e) })} />
              </label>
              <label class="w-check">
                <input type="checkbox" data-testid="assign-review" checked={f.review} onChange={(e) => patch({ review: checked(e) })} />
                Request an independent review
              </label>
              {f.review && (
                <label class="w-field">
                  Reviewer
                  <select data-testid="assign-reviewer" value={reviewerOf(f, members, lead)} onChange={(e) => patch({ reviewer: value(e) })}>
                    {reviewers.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
                  </select>
                </label>
              )}
            </div>
          </details>
        </div>

        <footer class="w-dlg-foot">
          <p class="w-note" data-testid="assign-receives" dir="auto">{receivesLine(f, members, lead)}</p>
          {error !== undefined && <p class="w-bad" role="alert" data-testid="assign-error" dir="auto">{error}</p>}
          <p class="w-note" id="w-assign-why" aria-live="polite" data-testid="assign-why" dir="auto">{why}</p>
          {ask !== undefined ? (
            <div class="w-ask" role="group" aria-labelledby="w-assign-ask">
              <p id="w-assign-ask" dir="auto">{ask === "steer" ? `${lead.name} is working. Send it into the running turn?` : draft ? "Discard your changes? Your message draft is kept." : "Discard what you entered?"}</p>
              {ask === "steer" && <p class="w-note" id="w-assign-queue-help" dir="auto">Queue instead: {lead.name} gets it when this turn ends.</p>}
              <div class="w-foot">
                <button type="button" class={buttonClass("secondary")} data-testid="assign-back" onClick={() => setAsk(undefined)}>{ask === "steer" ? "Back" : "Keep editing"}</button>
                {ask === "steer" && <button type="button" class={buttonClass("secondary")} data-testid="assign-queue" aria-describedby="w-assign-queue-help" onClick={() => answer(false)}>Queue instead</button>}
                <button type="button" class={buttonClass("primary")} data-testid="assign-confirm" onClick={ask === "steer" ? () => answer(true) : onClose}>{ask === "steer" ? "Send into the running turn" : "Discard"}</button>
              </div>
            </div>
          ) : (
            <div class="w-foot">
              <button type="button" class={buttonClass("secondary")} data-testid="assign-cancel" onClick={close}>Cancel</button>
              <button type="button" class={buttonClass("primary")} data-testid="assign-submit" aria-describedby="w-assign-why" disabled={busy || why !== undefined} onClick={submit}>
                {busy ? "Assigning…" : "Assign task"}
                <Icon name="arrow-right" />
              </button>
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}
