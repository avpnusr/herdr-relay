// The mounted "New assignment" dialog [lc98-f1w]: reads who can be assigned, sends `assign.create`, closes only on ok. One per Shell; every entry point calls openAssign.
import { useEffect } from "preact/hooks";
import { members as recorded } from "../members.ts";
import { useSignal } from "../useSignal.ts";
import { AssignmentDialog } from "./AssignmentDialog.tsx";
import type { AssignmentInitial } from "./types.ts";
import { useRead } from "./useRead.ts";
import { assigning, forgetWrite, submitWork, workWrites } from "./workclient.ts";
import { dialogMembers, missionChoices, readText, writeText } from "./workmap.ts";

export function AssignHost() {
  const open = useSignal(assigning);
  return open === undefined ? null : <Assign key={open.n} {...open} />;
}

function Assign({ session, initial, n }: { session: string; initial: AssignmentInitial; n: number }) {
  const members = useRead({ t: "work.members", session });
  const missions = useRead({ t: "work.missions", session });
  const intent = `assign:${n}`;
  const write = useSignal(workWrites).get(intent);
  const close = () => {
    forgetWrite(intent);
    if (assigning.get()?.n === n) assigning.set(undefined);
  };
  useEffect(() => { if (write?.phase === "ok") close(); }, [write?.phase]);
  const team = members.data === undefined ? undefined : dialogMembers(members.data);
  const record = useSignal(recorded).get(session)?.lead; // who the lead is, while work.members is not there
  // a preset mission must be in the list before anything can be said about it
  const waiting = team === undefined || (initial.mission !== undefined && missions.phase === "loading");
  const blocked = members.phase === "error" ? readText(members.error!) : waiting ? "Reading the team…" : team.why;
  const error = writeText(write);
  return (
    <AssignmentDialog members={team?.members ?? []} lead={team?.lead ?? { name: record?.name ?? "the lead", avatar: record?.avatar ?? "milo", working: false }} missions={missions.data !== undefined ? missionChoices(missions.data) : []} initial={initial}
      {...(blocked !== undefined ? { blocked } : {})} busy={write?.phase === "sending"} {...(error !== undefined ? { error } : {})}
      onSubmit={(draft) => submitWork(intent, { t: "assign.create", session, ...draft })} onClose={close} />
  );
}
