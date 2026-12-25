// The records' assignment rows outside the mission page [lc98-f6, G1]: the queue page and the drawer. Same rows, same states, same actions.
// `rows` is undefined while `work.*` has not answered: the caller then shows what it showed before.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import { goToAgent } from "../room/openagent.ts";
import { AssignmentRow } from "./AssignmentRow.tsx";
import { RecordHistory } from "./History.tsx";
import type { AssignmentView } from "./types.ts";
import { useRead } from "./useRead.ts";
import { useRowActions } from "./useRowActions.tsx";
import { assignmentView, writeText } from "./workmap.ts";

export interface DrawRow { testid?: string; cls?: string; extra?: ComponentChildren; pane?: string | undefined; history?: boolean }

export function useRecords(session: string, on: boolean, pick: (rows: AssignmentView[]) => AssignmentView[] = (r) => r, leave?: () => void) {
  const data = useRead(on ? { t: "work.missions", session } : undefined).data;
  const rows = data === undefined ? undefined : pick(data.assignments.map((a) => assignmentView(a, nowMs(), session)));
  const act = useRowActions(session, {
    rows: rows ?? [], idle: (rows?.length ?? 0) === 0, leave,
    missionOf: (row) => {
      const id = data?.assignments.find((a) => a.id === row.id)?.mission;
      return data?.missions.some((m) => m.id === id && (m.status === "active" || m.status === "needs_attention")) === true ? id : undefined;
    },
  });
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  const nameOf = (key: string): string | undefined => (key === "lead" ? act.team.data?.lead?.name : act.team.data?.members.find((m) => m.key === key)?.name);
  const draw = (row: AssignmentView, o: DrawRow = {}) => (
    <AssignmentRow key={row.id} session={session} row={row} open={open.has(row.id)} onToggle={() => toggle(row.id)} busy={act.busy}
      onAction={act.onAction} onAnswer={act.onAnswer} onMessageLead={act.onMessageLead}
      {...(o.testid !== undefined ? { testid: o.testid } : {})} {...(o.cls !== undefined ? { cls: o.cls } : {})} {...(o.extra !== undefined ? { extra: o.extra } : {})}
      {...(o.pane !== undefined ? { onOpen: () => goToAgent(session, o.pane!, false) } : {})}
      {...(o.history === true ? { history: <RecordHistory session={session} id={row.id} nameOf={nameOf} /> } : {})} />
  );
  const failed = act.rowDialog ? undefined : writeText(act.write);
  const said = failed === undefined && act.note === undefined ? null
    : <p class="w-note" role="status" data-testid="assignment-said" dir="auto">{[failed, act.note].filter(Boolean).join(" ")}</p>;
  return {
    rows, more: data?.more === true, notice: data?.notice, team: act.team.data, draw, said, dialogs: act.rowDialogs,
    expand: (id: string) => setOpen((s) => (s.has(id) ? s : new Set(s).add(id))),
  };
}
