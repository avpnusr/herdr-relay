// What an assignment row can do [lc98-f6]: the writes, the answer to a question and the Edit/Reassign dialogs. The mission page, the queue page and the drawer share it.
import { useEffect, useState } from "preact/hooks";
import { leadPaneOf } from "../../../src/shared/teamnames.ts";
import { composerState, draftOf, promptBlock, sendQuick, setDraft } from "../composer.ts";
import { paneKey } from "../panes.ts";
import { goToAgent } from "../room/openagent.ts";
import { trees } from "../store.ts";
import { useSignal } from "../useSignal.ts";
import { briefSection, type RowAction } from "./missionlogic.ts";
import { EditAssignmentDialog, ReassignDialog, type RowRead } from "./RowDialogs.tsx";
import type { AssignmentView, LeadChoice, MemberChoice } from "./types.ts";
import { useRead } from "./useRead.ts";
import { openAssign, retryReads, submitWork, workWrites, type WriteMsg } from "./workclient.ts";
import { answerDraft, dialogMembers, readText, writeText } from "./workmap.ts";

const CANCEL_MODE = { cancel: "queued", stop: "stop", close: "final" } as const;

let dialogs = 0; // one intent per opened dialog: a retry keeps its op, the next dialog gets a new one

/** The record behind one row: the brief of an assignment the server wrote. */
function useDetail(session: string, id: string | undefined): RowRead & { loaded: boolean } {
  const read = useRead(id === undefined ? undefined : { t: "work.assignment", session, id });
  const brief = read.data?.brief;
  const meta = read.data?.assignment.meta;
  return {
    detail: read.data === undefined ? undefined : {
      owned: brief !== undefined,
      text: briefSection(brief ?? "", "Objective"), expect: briefSection(brief ?? "", "Expected outcome"), extra: briefSection(brief ?? "", "Additional instructions"),
      ...(meta !== undefined ? { meta } : {}),
    },
    readError: read.data === undefined && read.error !== undefined ? readText(read.error) : undefined,
    onRetry: () => retryReads(session),
    loaded: read.data !== undefined || read.error !== undefined,
  };
}

export function useRowActions(session: string, o: {
  rows: readonly AssignmentView[];
  /** The mission "Assign again" puts the new one into; undefined = none. */
  missionOf(row: AssignmentView): string | undefined;
  /** Nothing to act on: the team is not read. */
  idle?: boolean;
  /** Closes what the rows are in (the drawer): a dialog of the shell must not lie under it. */
  leave?: (() => void) | undefined;
}) {
  const team = useRead(o.idle === true ? undefined : { t: "work.members", session });
  const [last, setLast] = useState<string>(); // the intent of the last write from this page
  const [dialog, setDialog] = useState<{ kind: "edit" | "reassign"; part: string; intent: string }>();
  const [again, setAgain] = useState<string>(); // the cancelled assignment whose record is being read
  const [answer, setAnswer] = useState<{ text: string } | { refused: string }>();
  const write = useSignal(workWrites).get(last ?? "");
  const composer = useSignal(composerState);
  const tree = useSignal(trees).get(session);
  const people = team.data === undefined ? undefined : dialogMembers(team.data);
  const lead: LeadChoice = people?.lead ?? { name: "the lead", avatar: "milo", working: false };
  const members: MemberChoice[] | undefined = people?.members;
  // [af1 A5-5] an answer goes only to the pane the server's record names as lead AND the tree still shows as it (as room/decisions.ts): a lone unnamed agent is no proof
  const told = useRead(o.idle === true ? undefined : { t: "work.decisions", session }).data;
  const named = leadPaneOf(tree, session);
  const leadPane = told?.state === "ok" && told.leadPane === named ? named : undefined;
  const rowOf = (part: string) => o.rows.find((r) => r.parts.some((p) => p.id === part));
  const partOf = (part: string) => rowOf(part)?.parts.find((p) => p.id === part);
  const submit = (intent: string, msg: WriteMsg) => { setLast(intent); setAnswer(undefined); submitWork(intent, msg); };
  const close = () => setDialog(undefined);
  useEffect(() => { if (write?.phase === "ok") close(); }, [write?.phase]);
  const open = useDetail(session, dialog?.part);
  const old = useDetail(session, again);
  useEffect(() => {
    if (again === undefined || !old.loaded) return;
    setAgain(undefined);
    const row = rowOf(again), p = partOf(again);
    if (row === undefined || p === undefined) return;
    const was = old.detail;
    if (was === undefined) { setAnswer({ refused: `${old.readError} Nothing was opened.` }); return; } // without its record the brief would go out as the title alone [lc98-f10]
    const mission = o.missionOf(row);
    const initial = {
      title: row.title, text: was.text || row.title, replaces: again,
      ...(was.expect ? { expect: was.expect } : {}), ...(was.extra ? { extra: was.extra } : {}),
      members: (members ?? []).filter((m) => m.name === p.member.name).map((m) => m.key),
      ...(mission !== undefined ? { mission } : {}),
    };
    if (o.leave === undefined) { openAssign(session, initial); return; }
    o.leave();
    queueMicrotask(() => openAssign(session, initial)); // after the drawer is gone, like its menu's own "Assign a task"
  }, [again, old.loaded]);

  const onAction = (action: RowAction, part: string) => {
    if (partOf(part) === undefined) return;
    if (action === "edit" || action === "reassign") { setLast(undefined); setDialog({ kind: action, part, intent: `assign-${action}:${++dialogs}` }); return; }
    if (action === "again") { setAgain(part); return; }
    if (action === "done") { submit(`done:${part}`, { t: "assign.done", session, id: part }); return; }
    submit(`cancel:${part}:${action}`, { t: "assign.cancel", session, id: part, mode: CANCEL_MODE[action] });
  };
  const notRunning = `${lead.name} is not running in this session.`;
  const noAnswer = told?.state === "ok" ? notRunning : "The lead could not be checked yet. Try again."; // only an `ok` read can say the lead is not there
  const onAnswer = (ask: string, option: string) => {
    if (leadPane === undefined) { setAnswer({ refused: noAnswer }); return; }
    const text = `Answer to ${ask}: ${option}`;
    sendQuick(session, leadPane, text);
    const now = composerState.get();
    const node = tree!.panes[leadPane];
    setAnswer(now.status === "sending" && now.chip === text ? { text } : { refused: `Not sent. ${promptBlock(node?.status, node?.agent) ?? "Open the message box and send it there."}` });
  };
  const onMessageLead = (ask?: string) => {
    const to = ask === undefined ? named : leadPane; // without a question it only opens the message box
    if (to === undefined) { setAnswer({ refused: ask === undefined ? notRunning : noAnswer }); return; }
    if (ask !== undefined) setDraft(session, to, answerDraft(draftOf(session, to).text, ask)); // a draft only: nothing is sent
    goToAgent(session, to, false, undefined, true);
  };
  const note = answer === undefined ? undefined : "refused" in answer ? answer.refused
    : leadPane === undefined || composer.status === "idle" || composer.key !== paneKey(session, leadPane) || composer.chip !== answer.text ? undefined
      : composer.status === "sending" ? "Sending your answer…" : composer.status === "sent" ? "Your answer was sent." : composer.reason;
  const busy = write?.phase === "sending";
  const part = dialog === undefined ? undefined : partOf(dialog.part);
  const dialogError = writeText(dialog !== undefined && last === dialog.intent ? write : undefined);

  const rowDialogs = dialog === undefined || part === undefined ? null : dialog.kind === "edit" ? (
    <EditAssignmentDialog key={dialog.intent} row={rowOf(dialog.part)!} {...open} busy={busy} error={dialogError} onClose={close}
      onSubmit={(patch) => submit(dialog.intent, { t: "assign.edit", session, id: dialog.part, ...patch })} />
  ) : (
    <ReassignDialog key={dialog.intent} part={part} members={members} lead={lead} {...open} busy={busy} error={dialogError} onClose={close}
      onPick={(to) => submit(dialog.intent, { t: "assign.move", session, id: dialog.part, to })} />
  );
  return { team, lead, last, write, busy, submit, note, onAction, onAnswer, onMessageLead, rowDialogs, rowDialog: part !== undefined, closeRowDialog: close };
}
