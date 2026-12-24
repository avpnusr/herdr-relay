// [lc94-p10b] What "My team" has for a team as a whole (SidebarTeam.tsx draws the rows): the header menu, reorder mode and the notes about activate, restart and order.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { MembersState } from "../../src/shared/membersview.ts";
import type { SessionTree } from "../../src/shared/protocol.ts";
import { CODE_TEXT } from "./memberadd.ts";
import { activate, dismissOp, orderFailed, restart, sendOrder, teamOp } from "./memberedit.ts";
import { MemberMenu } from "./MemberMenu.tsx";
import { activatedText, movedTo, teamActions, type TeamEntry } from "./sidebarteam.ts";
import { openTemplates } from "./templatedraft.ts";
import { historyFor } from "./teamhistory.ts";
import { MenuItem, MenuSep } from "./ui/Menu.tsx";
import { useSignal } from "./useSignal.ts";

const SORTS = [["name", "Sort by name"], ["role", "Sort by role"], ["activity", "Sort by activity"]] as const;
export type Sort = (typeof SORTS)[number][0];

export interface TeamMenuProps {
  open: boolean; onOpen(open: boolean): void;
  session: string; state: MembersState | undefined; tree: SessionTree | undefined; templates: boolean;
  onAdd(): void; /** a dialog opens: the phone drawer makes way */ onTemplates(): void; onReorder(): void; onSort(sort: Sort): void;
}

export function TeamMenu({ open, onOpen, session, state, tree, templates, onAdd, onTemplates, onReorder, onSort }: TeamMenuProps) {
  const root = useRef<HTMLSpanElement>(null);
  const can = teamActions(state);
  // the focus goes back to "..." first, so that a dialog remembers it
  const run = (act: () => void) => () => { root.current?.querySelector<HTMLElement>('[data-testid="team-menu"]')?.focus(); onOpen(false); act(); };
  return (
    <span ref={root}>
      <MemberMenu id="side-team-menu" label="Team actions" testid="team-menu" buttonClass="side-sec-btn" open={open} onOpen={onOpen}>
        <MenuItem icon="plus" data-testid="team-menu-add" onClick={run(onAdd)}>Add team member</MenuItem>
        {templates && <MenuItem icon="bookmark" data-testid="team-menu-templates" onClick={run(() => { openTemplates(); onTemplates(); })}>Manage templates</MenuItem>}
        {can.history && <MenuItem icon="activity" data-testid="team-menu-history" onClick={run(() => { historyFor.set(session); onTemplates(); })}>Team history</MenuItem>}
        {can.order && (
          <>
            <MenuSep />
            <MenuItem icon="menu" data-testid="team-menu-reorder" onClick={run(onReorder)}>Reorder team</MenuItem>
            {SORTS.map(([sort, text]) => <MenuItem key={sort} checked={can.sort === sort} data-testid={`team-menu-sort-${sort}`} onClick={run(() => onSort(sort))}>{text}</MenuItem>)}
          </>
        )}
        {can.activate && tree !== undefined && (
          <>
            <MenuSep />
            <MenuItem icon="bolt" data-testid="team-activate" onClick={run(() => activate(session, tree.instance))}>Activate for this team</MenuItem>
          </>
        )}
      </MemberMenu>
    </span>
  );
}

/** Reorder mode: a local order of the member keys, sent once by Done. Up and down buttons for the keyboard, a drag handle for the pointer. */
export function useReorder(session: string, state: MembersState | undefined, keys: readonly string[]) {
  const [draft, setDraft] = useState<string[]>();
  const [moved, setMoved] = useState<{ key: string; dir: -1 | 1; text: string }>();
  const root = useRef<HTMLElement>(null);
  const dragged = useRef<string | undefined>(undefined);
  const order = draft === undefined ? undefined : [...draft.filter((k) => keys.includes(k)), ...keys.filter((k) => !draft.includes(k))];
  useLayoutEffect(() => { // the keyed row may have been re-inserted by the move: the focus goes back to the moved member's button
    if (moved === undefined) return;
    const find = (dir: string) => root.current?.querySelector<HTMLButtonElement>(`[data-testid="team-${dir}-${moved.key}"]:enabled`);
    (moved.dir < 0 ? find("up") ?? find("down") : find("down") ?? find("up"))?.focus();
  }, [moved]);
  const move = (key: string, to: number, dir: -1 | 1) => {
    const next = movedTo(order!, key, to);
    const name = state?.members.find((m) => m.key === key)?.name ?? key;
    setDraft(next);
    setMoved({ key, dir, text: `${name} is now ${next.indexOf(key) + 1} of ${next.length}.` });
  };
  const end = (save: boolean) => {
    if (save && state !== undefined && order !== undefined && order.join() !== keys.join()) sendOrder(session, state.rev, "manual", order);
    setDraft(undefined);
    setMoved(undefined);
    root.current?.querySelector<HTMLElement>('[data-testid="team-menu"]')?.focus();
  };
  const drop = () => { dragged.current = undefined; };
  const handle = (key: string) => ({
    onPointerDown: (e: PointerEvent) => { e.preventDefault(); dragged.current = key; (e.currentTarget as Element).setPointerCapture(e.pointerId); },
    onPointerMove: (e: PointerEvent) => {
      if (dragged.current !== key || order === undefined) return;
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-member]")?.dataset.member;
      if (over !== undefined && over !== key) move(key, order.indexOf(over), order.indexOf(over) < order.indexOf(key) ? -1 : 1);
    },
    onPointerUp: drop,
    onPointerCancel: drop,
  });
  return {
    root, order, live: moved?.text, move, end, handle,
    start: () => setDraft([...keys]),
    reset: () => { setDraft(undefined); setMoved(undefined); },
  };
}

export function ReorderControls({ entry, order, move }: { entry: TeamEntry; order: readonly string[]; move(key: string, to: number, dir: -1 | 1): void }) {
  const key = entry.member!.key;
  const i = order.indexOf(key);
  return (
    <>
      <button type="button" class="order-btn" data-testid={`team-up-${key}`} aria-label={`Move ${entry.label} up`} disabled={i === 0} onClick={() => move(key, i - 1, -1)}>▲</button>
      <button type="button" class="order-btn" data-testid={`team-down-${key}`} aria-label={`Move ${entry.label} down`} disabled={i === order.length - 1} onClick={() => move(key, i + 1, 1)}>▼</button>
    </>
  );
}

export function TeamNotes({ session, state, tree, restarting, onRestarting }: { session: string; state: MembersState | undefined; tree: SessionTree | undefined; restarting: string | undefined; onRestarting(key: string | undefined): void }) {
  const op = useSignal(teamOp);
  const notOrdered = useSignal(orderFailed) === session;
  const ask = state?.members.find((m) => m.key === restarting);
  const shown = op !== undefined && op.session === session && op.kind !== "model" ? op : undefined;
  const name = state?.members.find((m) => m.key === shown?.key)?.name ?? shown?.key;
  return (
    <>
      {notOrdered && (
        <div class="side-note" role="alert" data-testid="team-order-failed">
          <span>The team changed meanwhile, so the order was not saved.</span>
          <button type="button" onClick={() => orderFailed.set(undefined)}>Dismiss</button>
        </div>
      )}
      {ask !== undefined && (
        <div class="side-note" role="group" aria-label={`Restart ${ask.name}?`} data-testid="team-restart-ask">
          <span>pi is not running in the pane of <bdi>{ask.name}</bdi>. Start it there again?</span>
          <button type="button" data-testid="team-restart-no" onClick={() => onRestarting(undefined)}>Cancel</button>
          <button type="button" class="primary" data-testid="team-restart-yes" disabled={tree === undefined} onClick={() => { restart(session, tree!.instance, ask.key); onRestarting(undefined); }}>Restart</button>
        </div>
      )}
      {shown !== undefined && (
        <div class="side-note" role="status" data-testid="team-op">
          {shown.phase === "sending" ? <span>{shown.kind === "activate" ? "Activating…" : <>{shown.kind === "keep" ? "Cancelling the removal of" : "Restarting"} <bdi>{name}</bdi>…</>}</span>
            : shown.phase === "lost" ? <span>No answer came back, so the result is unknown.</span>
              : shown.phase === "refused" ? <span>{shown.kind === "activate" ? "Not activated." : shown.kind === "keep" ? "Not cancelled." : "Not restarted."} {CODE_TEXT[shown.code ?? "failed"]}</span>
                : shown.kind === "restart" ? <span><bdi>{name}</bdi> was started again.</span>
                  : shown.kind === "keep" ? <span><bdi>{name}</bdi> stays in the team.</span>
                  : activatedText(state, shown.activated, shown.waiting).map((l) => <span key={l} dir="auto">{l}</span>)}
          {shown.phase !== "sending" && <button type="button" data-testid="team-op-dismiss" onClick={dismissOp}>Dismiss</button>}
        </div>
      )}
    </>
  );
}
