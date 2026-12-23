// Settings > Quick replies: the editor of the reply chips (a setting every device shares). Rows are text inputs; a text is saved on blur or Enter, a move or delete after a short pause, and when the
// panel closes: never per keystroke. Every text is a controlled input value or a text node; the counter and the problem lines come from quickreplies.ts. Its status line is its own.
import { QUICK_REPLY_CHARS, QUICK_REPLY_MAX } from "../../src/shared/quickreplies.ts";
import { addRow, beginQuickEdit, commitRow, deleteRow, duplicateIds, editRow, moveRow, quickDraft, quickReplies, quickStatus, replyChars, replyProblem, DUPLICATE_TEXT } from "./quickreplies.ts";
import { settingsLoaded } from "./sessionorder.ts";
import { useSignal } from "./useSignal.ts";

export function QuickRepliesEditor() {
  const draft = useSignal(quickDraft);
  const list = useSignal(quickReplies);
  const st = useSignal(quickStatus);
  const ready = useSignal(settingsLoaded); // before the first `settings` push the list is the starters: no preview of them
  const rows = draft ?? list.map((text, id) => ({ id, text })); // ids = positions: the inputs keep their identity when a draft opens
  const dups = duplicateIds(rows);
  return (
    <div class="quick-editor">
      {rows.length === 0 && <p class="quick-empty hint">No quick replies: the reply box shows no chips.</p>}
      {rows.map((r, i) => {
        const problem = replyProblem(r.text);
        const dup = dups.has(r.id);
        return (
          <div key={r.id} class="quick-edit-row">
            <div class="quick-edit-line">
              <input
                class="quick-input" data-testid="quick-row" type="text" dir="auto" value={r.text} maxLength={QUICK_REPLY_CHARS} aria-label={`Quick reply ${i + 1}`} aria-invalid={problem !== undefined || dup ? "true" : "false"}
                autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false}
                onFocus={beginQuickEdit} onInput={(e) => editRow(r.id, (e.currentTarget as HTMLInputElement).value)} onBlur={commitRow}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); commitRow(); } }}
              />
              <button type="button" class="quick-btn" data-testid="quick-up" aria-label={`Move reply ${i + 1} up`} disabled={i === 0} onClick={() => moveRow(r.id, -1)}>▲</button>
              <button type="button" class="quick-btn" data-testid="quick-down" aria-label={`Move reply ${i + 1} down`} disabled={i === rows.length - 1} onClick={() => moveRow(r.id, 1)}>▼</button>
              <button type="button" class="quick-btn" data-testid="quick-del" aria-label={`Delete reply ${i + 1}`} onClick={() => deleteRow(r.id)}>✕</button>
            </div>
            <div class="quick-edit-meta">
              <span class="quick-count" data-testid="quick-count">{replyChars(r.text)} / {QUICK_REPLY_CHARS}</span>
              {problem !== undefined && <span class="quick-problem" role="alert" data-testid="quick-problem">{problem}</span>}
              {dup && <span class="quick-problem" data-testid="quick-dup">{DUPLICATE_TEXT}</span>}
            </div>
          </div>
        );
      })}
      <button type="button" class="quick-add" data-testid="quick-add" disabled={rows.length >= QUICK_REPLY_MAX} onClick={addRow}>Add reply</button>
      <p class="quick-status" role="status" data-testid="quick-status" data-kind={st.kind}>{st.kind === "saving" ? "Saving…" : st.text ?? ""}</p>
      {ready && list.length > 0 && (
        <div class="quick-preview" data-testid="quick-preview">
          <p class="quick-note">Preview: the chips as the reply box shows them.</p>
          <div class="quick-row">{list.map((t) => <span key={t} class="quick-chip" dir="auto">{t}</span>)}</div>
        </div>
      )}
      <p class="quick-note">Up to {QUICK_REPLY_MAX} replies of {QUICK_REPLY_CHARS} characters, shared by all your devices. A tap in the reply box sends the text at once.</p>
    </div>
  );
}
