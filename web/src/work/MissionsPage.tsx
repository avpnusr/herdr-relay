// The pages of #/s/<s>/missions[/<id>] [lc98-f1w]: the screens of lc98-f2a on the work store. Every change is a wire write; the answer's `work.head` brings the new record.
import { useEffect, useState } from "preact/hooks";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { nowMs } from "../clock.ts";
import { missionsHref } from "../route.ts";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { MissionDetail } from "./MissionDetail.tsx";
import { MissionEditor } from "./MissionEditor.tsx";
import { MissionList } from "./MissionList.tsx";
import { Box, PageHead, WorkPage } from "./parts.tsx";
import { useRead } from "./useRead.ts";
import { useRowActions } from "./useRowActions.tsx";
import { useUsage } from "./useUsage.ts";
import { openAssign, retryReads, submitWork, workWrites } from "./workclient.ts";
import { assignmentView, detailView, linkChoices, missionCards, noticeOf, readText, writeText } from "./workmap.ts";

export function MissionsPage({ session, id }: { session: string; id?: string | undefined }) {
  return id === undefined ? <Index key={session} session={session} /> : <Detail key={`${session}/${id}`} session={session} id={id} />;
}

let editors = 0; // one intent per opened editor: a retry keeps its op, the next editor gets a new one

function Index({ session }: { session: string }) {
  const read = useRead({ t: "work.missions", session });
  const [editor, setEditor] = useState<string>();
  const write = useSignal(workWrites).get(editor ?? "");
  useEffect(() => { if (write?.phase === "ok") setEditor(undefined); }, [write?.phase]);
  const data = read.data;
  const failed = read.error !== undefined ? readText(read.error) : undefined;
  const notice = data === undefined ? undefined : noticeOf(data) ?? failed;
  const error = writeText(write);
  return (
    <>
      <MissionList team={sanitizeLabel(session)} missions={data === undefined ? [] : missionCards(session, data, nowMs())} loading={read.phase === "loading"}
        {...(data === undefined && failed !== undefined ? { unavailable: failed } : {})} {...(notice !== undefined ? { notice } : {})}
        onNew={() => setEditor(`mission-new:${++editors}`)} />
      {editor !== undefined && (
        <MissionEditor busy={write?.phase === "sending"} {...(error !== undefined ? { error } : {})} onClose={() => setEditor(undefined)}
          onSubmit={(d) => submitWork(editor, { t: "mission.create", session, title: d.title!, objective: d.objective!, ...(d.criteria !== undefined ? { criteria: d.criteria } : {}) })} />
      )}
    </>
  );
}

function Detail({ session, id }: { session: string; id: string }) {
  const read = useRead({ t: "work.mission", session, id });
  const [linking, setLinking] = useState(false);
  const all = useRead(linking ? { t: "work.missions", session } : undefined);
  const [editing, setEditing] = useState<string>(); // the intent of the open mission editor
  const data = read.data;
  const mission = data?.mission;
  const active = mission?.status === "active" || mission?.status === "needs_attention";
  const rows = mission?.assignments.map((a) => assignmentView(a, nowMs(), session)) ?? [];
  const act = useRowActions(session, { rows, missionOf: () => (active ? id : undefined) });
  const { write, busy, submit } = act;
  const [usageAsked, setUsageAsked] = useState(false);
  const usage = useUsage(session, usageAsked, mission?.assignments ?? []);
  useEffect(() => { if (write?.phase === "ok") setEditing(undefined); }, [write?.phase]);
  useEffect(() => { setEditing(undefined); act.closeRowDialog(); }, [mission?.status]); // what the dialog was opened on is gone

  if (mission === undefined) {
    return (
      <WorkPage testid="mission-detail">
        <PageHead crumbs={[{ label: "Missions", href: missionsHref(session) }, { label: sanitizeLabel(session) }]} title="Mission" />
        <Box class="w-empty">
          {read.error === undefined ? <p role="status">Loading the mission…</p> : (
            <>
              <p dir="auto">{readText(read.error)}</p>
              <Button data-testid="mission-retry" onClick={() => retryReads(session)}>Try again</Button>
            </>
          )}
        </Box>
      </WorkPage>
    );
  }

  const shownMission = detailView(mission, act.lead, nowMs(), session);
  const view = usage === undefined ? shownMission : { ...shownMission, usage: usage.total, assignments: shownMission.assignments.map((r) => ({ ...r, usage: usage.value(r.id) })) };
  const error = writeText(write) ?? (read.error !== undefined ? readText(read.error) : undefined);
  const editorWrite = editing !== undefined && act.last === editing ? write : undefined;
  const editorError = writeText(editorWrite);
  const shown = [noticeOf(data!), act.note].filter(Boolean).join(" ");

  return (
    <>
      <MissionDetail team={sanitizeLabel(session)} missionsHref={missionsHref(session)} mission={view} busy={busy}
        {...(error !== undefined && editing === undefined && !act.rowDialog ? { error } : {})} {...(shown !== "" ? { note: shown } : {})}
        onAdd={() => openAssign(session, { mission: id })}
        onEdit={() => setEditing(`mission-edit:${++editors}`)}
        onState={(to, criteria) => submit(`state:${id}:${to}`, { t: "mission.state", session, id, to, ...(criteria !== undefined ? { criteria } : {}) })}
        onAction={act.onAction} onAnswer={act.onAnswer} onMessageLead={act.onMessageLead} onUsage={() => setUsageAsked(true)} session={session}
        {...(all.data !== undefined ? { linkable: linkChoices(all.data.assignments) } : all.error !== undefined ? { linkable: [] } : {})}
        onLinkOpen={() => setLinking(true)}
        onLink={(assignment, on) => submit(`link:${id}:${assignment}:${on}`, { t: "mission.link", session, id, assignment, on })} />
      {editing !== undefined && (
        <MissionEditor mission={{ title: mission.title, objective: mission.objective, criteria: mission.criteria, rev: mission.rev }} busy={busy} stale={editorWrite?.code === "changed"}
          {...(editorError !== undefined && editorWrite?.code !== "changed" ? { error: editorError } : {})} onClose={() => setEditing(undefined)}
          onSubmit={(d) => submit(editing, { t: "mission.edit", session, id, ...d, rev: d.rev ?? mission.rev })} />
      )}
      {act.rowDialogs}
    </>
  );
}
