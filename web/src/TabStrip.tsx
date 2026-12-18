// The tabs of the selected space, active tab filled. On a phone it scrolls horizontally and carries the drawer toggle.
// The ACTIVE tab can be renamed inline (tab rename spec): a pencil button or a double click replaces its link by a small form. An <input> is not allowed inside an <a>,
// so the link is swapped for the form. The typed text is a controlled value of the draft in tabrename.ts (never the tree's label); every message is a text node.
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { ideasHref, queueHref, tabHref } from "./route.ts";
import type { Selection, TabRow } from "./shellstate.ts";
import { Dot } from "./Dot.tsx";
import { scrollLeftFor } from "./tabscroll.ts";
import { cancelRename, openRename, renameField, renameNotice, renameView, setRenameDraft, submitRename, type RenameField } from "./tabrename.ts";
import { useSignal } from "./useSignal.ts";

const keep = (e: Event) => e.preventDefault(); // a press on a form button must not move the focus: iOS would blur the input first and the blur would cancel before the click lands

function RenameForm({ field }: { field: RenameField }) {
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const saving = field.status === "saving";
  const v = renameView(field.draft);
  // a layout effect: it runs inside the tap that opened the field, which is what makes iOS open the keyboard (the reply dialog's precedent)
  useLayoutEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  return (
    <form
      ref={form} class="tab-rename" data-testid="tab-rename-form" aria-label="Rename tab"
      onSubmit={(e) => { e.preventDefault(); submitRename(); }}
      onFocusOut={(e) => { if (field.status !== "saving" && !form.current?.contains(e.relatedTarget as Node | null)) cancelRename(); }} // leaving the form cancels (never while saving)
    >
      <input
        ref={input} class="tab-rename-input" data-testid="tab-rename-input" aria-label="Tab name" value={field.draft} readOnly={saving}
        maxLength={80} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false} enterkeyhint="done"
        onInput={(e) => setRenameDraft((e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelRename(); } }} // the drawer's and the row menu's document listeners must not also react
      />
      <button type="submit" class="tab-rename-btn" data-testid="tab-rename-save" aria-label="Save name" disabled={v.saveDisabled || saving} onPointerDown={keep}>✓</button>
      <button type="button" class="tab-rename-btn" data-testid="tab-rename-cancel" aria-label="Cancel renaming" onPointerDown={keep} onClick={cancelRename}>✕</button>
    </form>
  );
}

/** `ideas` = the Ideas chip at the right end of the strip, a plain flex item OUTSIDE the scrolling tab list (it overlays nothing): `count` is `chipCount(...)`, `active` while the Ideas view is shown. */
export function TabStrip({ session, tabs, sel, drawerOpen, onDrawer, ideas, queue }: { session: string | undefined; tabs: TabRow[]; sel: Selection; drawerOpen: boolean; onDrawer(): void; ideas?: { session: string; count: string | undefined; active: boolean }; queue?: { session: string; active: boolean } }) {
  const field = useSignal(renameField);
  const notice = useSignal(renameNotice);
  const open = session !== undefined && field !== undefined && field.session === session ? field : undefined;
  const list = useRef<HTMLElement>(null);
  const tabKey = tabs.map((t) => t.tabId).join(",");
  // the active tab (with its pencil) must not stay clipped when it is selected from the drawer or the list changes; the .tablist is scrolled directly (the page itself must not move), focus is not touched, and not while the rename form is open
  useEffect(() => {
    if (open !== undefined || list.current === null) return;
    const item = list.current.querySelector<HTMLElement>("a.tab.active")?.parentElement;
    if (!item) return;
    const l = list.current.getBoundingClientRect();
    const r = item.getBoundingClientRect();
    const to = scrollLeftFor(l.width, list.current.scrollLeft, r.left - l.left + list.current.scrollLeft, r.width);
    if (to !== list.current.scrollLeft) list.current.scrollLeft = to;
  }, [sel.tab, tabKey, open === undefined]);
  const reason = open?.reason ?? (open !== undefined && open.draft !== open.seed && renameView(open.draft).saveDisabled ? renameView(open.draft).problem : undefined) ?? notice;
  return (
    <>
      <div class={`tabstrip${open !== undefined ? " renaming" : ""}`}>
        <button type="button" class="drawer-toggle" data-testid="drawer-toggle" aria-label="Sessions and agents" aria-expanded={drawerOpen} onClick={onDrawer}>☰</button>
        <nav class="tablist" ref={list} aria-label="Tabs">
          {session !== undefined && tabs.map((t) => (
            open !== undefined && open.tab === t.tabId
              ? <RenameForm key={t.tabId} field={open} />
              : (
                <span key={t.tabId} class="tab-item">
                  <a
                    class={`tab${t.selected ? " active" : ""}`} data-testid="tab" data-tab={t.tabId}
                    aria-current={t.selected ? "page" : undefined} href={tabHref(session, t.tabId)}
                    onDblClick={t.selected ? (e) => { e.preventDefault(); openRename(session, t.tabId); } : undefined}
                  >
                    {t.dot !== undefined && <Dot state={t.dot} />}
                    {t.label}
                  </a>
                  {t.selected && (
                    <button type="button" class="tab-pencil" data-testid="tab-rename" aria-label={`Rename tab ${t.label}`} onPointerDown={keep} onClick={() => openRename(session, t.tabId)}>✎</button>
                  )}
                </span>
              )
          ))}
        </nav>
        {ideas !== undefined && (
          <a class="ideas-chip" data-testid="ideas-chip" href={ideasHref(ideas.session)} aria-current={ideas.active ? "page" : undefined}>
            <span class="ideas-chip-label">Ideas</span>
            {ideas.count !== undefined && <><span class="ideas-chip-sep" aria-hidden="true">·</span><span class="ideas-chip-count">{ideas.count}</span></>}
          </a>
        )}
        {queue !== undefined && (
          <a class="queue-chip" data-testid="queue-chip" href={queueHref(queue.session)} aria-current={queue.active ? "page" : undefined}>
            <span class="queue-chip-label">Queue</span>
          </a>
        )}
      </div>
      {(open !== undefined || notice !== undefined) && (
        <div class="tab-rename-note">
          {open !== undefined && <span class="tab-rename-count" data-testid="tab-rename-count">{renameView(open.draft).count}</span>}
          {reason !== undefined && <span class="tab-rename-reason" role="alert" data-testid="tab-rename-reason">{reason}</span>}
          {open !== undefined && <span class="tab-rename-hint">Scripts that find tabs by name use this name.</span>}
        </div>
      )}
    </>
  );
}
