// The mounted "New assignment" dialog [lc98-f1w]: reads who can be assigned, sends `assign.create`, closes only on ok, then shows the receipt. One per Shell; every entry point calls openAssign.
import { useEffect, useRef, useState } from "preact/hooks";
import { clearDraftIf, draftOf, noteDraft } from "../composer.ts";
import { members as recorded } from "../members.ts";
import { useSignal } from "../useSignal.ts";
import { receiptOf, type Receipt } from "./assignlogic.ts";
import { AssignmentDialog } from "./AssignmentDialog.tsx";
import { AssignReceipt } from "./AssignReceipt.tsx";
import type { AssignmentInitial } from "./types.ts";
import { useRead } from "./useRead.ts";
import { assigning, forgetWrite, submitWork, workWrites, type DraftSource } from "./workclient.ts";
import { dialogMembers, missionChoices, readText, writeText } from "./workmap.ts";

type Recorded = Receipt & { n: number };

const MAYBE_RECORDED = "This text may already be recorded as an assignment. Check Missions before you send it.";
const NEWER_KEPT = "Recorded as an assignment. Your newer text is kept.";

export function AssignHost() {
  const open = useSignal(assigning);
  const [receipt, setReceipt] = useState<Recorded>(); // component state: gone with the Shell on logout
  return (
    <>
      {open !== undefined && <Assign key={open.n} {...open} onRecorded={setReceipt} />}
      <div class="w-receipt-live" role="status">
        {receipt !== undefined && <AssignReceipt key={receipt.n} receipt={receipt} onClose={() => setReceipt(undefined)} />}
      </div>
    </>
  );
}

function Assign({ session, initial, n, from, onRecorded }: { session: string; initial: AssignmentInitial; n: number; from?: DraftSource; onRecorded(r: Recorded | undefined): void }) {
  const members = useRead({ t: "work.members", session });
  const missions = useRead({ t: "work.missions", session });
  const intent = `assign:${n}`;
  const write = useSignal(workWrites).get(intent);
  const done = () => {
    forgetWrite(intent);
    if (assigning.get()?.n === n) assigning.set(undefined);
  };
  // [lc115] sticky: after "no answer" or a partly recorded result, a later clean refusal of the retry proves nothing about the first try
  const doubt = useRef(false);
  // "failed" may have written too [lc115 review P2-2]
  if (write?.phase === "noanswer" || (write?.phase === "refused" && (write.code === "failed" || write.perMember?.some((p) => p.ok) === true))) doubt.current = true;
  const close = () => { // Cancel, Escape, Discard: the draft stays
    const unknown = doubt.current || workWrites.get().get(intent)?.phase === "sending";
    done();
    if (from === undefined) return;
    if (unknown) noteDraft(session, from.pane, MAYBE_RECORDED);
    if (from.back !== undefined) queueMicrotask(from.back); // after the dialog is gone: it moves the focus on unmount
  };
  const team = members.data === undefined ? undefined : dialogMembers(members.data);
  const record = useSignal(recorded).get(session)?.lead; // who the lead is, while work.members is not there
  // a preset mission must be in the list before anything can be said about it
  const waiting = team === undefined || (initial.mission !== undefined && missions.phase === "loading");
  const blocked = members.phase === "error" ? readText(members.error!) : waiting ? "Reading the team…" : team.why;
  const error = writeText(write);
  const lead = team?.lead ?? { name: record?.name ?? "the lead", avatar: record?.avatar ?? "milo", working: false };
  useEffect(() => {
    if (write?.phase !== "ok") return;
    const r = receiptOf(session, write.perMember, team?.members ?? [], lead);
    onRecorded(r && { ...r, n }); // another assignment replaces the one before
    if (from !== undefined && !clearDraftIf(session, from.pane, from.text) && draftOf(session, from.pane).text !== "") noteDraft(session, from.pane, NEWER_KEPT);
    done();
  }, [write?.phase]);
  return (
    <AssignmentDialog members={team?.members ?? []} lead={lead} missions={missions.data !== undefined ? missionChoices(missions.data) : []} initial={initial}
      {...(from !== undefined ? { draft: true } : {})} {...(blocked !== undefined ? { blocked } : {})} busy={write?.phase === "sending"} {...(error !== undefined ? { error } : {})}
      onSubmit={(draft) => submitWork(intent, { t: "assign.create", session, ...draft })} onClose={close} />
  );
}
