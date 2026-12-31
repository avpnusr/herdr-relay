// One deliverable [lc98-f1w]: the viewer of lc98-f1a on `work.assignment` and /api/artifact. Approve and request-changes name the revision and its digest: what was read is what is judged.
import { useEffect, useState } from "preact/hooks";
import { previewOf } from "../agents/agentslogic.ts";
import { ReleaseBox } from "../agents/ReleaseBox.tsx";
import { leadPaneOf, paneOfName } from "../../../src/shared/teamnames.ts";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { nowMs } from "../clock.ts";
import { appendDraft, draftOf, setDraft } from "../composer.ts";
import { goToAgent } from "../room/openagent.ts";
import { nextResult } from "../room/roomwork.ts";
import { agentsHref, deliverablesHref, missionsHref, queueItemHref } from "../route.ts";
import { trees } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { artifactUrl, fetchText } from "./artifact.ts";
import { DeliverableViewer } from "./DeliverableViewer.tsx";
import { firstFile } from "./viewlogic.ts";
import { Box, PageHead, WorkPage } from "./parts.tsx";
import { ReviewRequest } from "./ReviewRequest.tsx";
import type { FileContent } from "./types.ts";
import { useRead } from "./useRead.ts";
import { retryReads, submitWork, workWrites, type WriteMsg } from "./workclient.ts";
import { deliverableOf, evidenceOf, noticeOf, readText, recipientsOf, writeText } from "./workmap.ts";

const TEXT_TYPES = ["markdown", "text", "code", "diff"];

export function DeliverableRoute({ session, id, query }: { session: string; id: string; query?: string | undefined }) {
  const read = useRead({ t: "work.assignment", session, id });
  const members = useRead({ t: "work.members", session });
  const data = read.data;
  const missionId = data?.assignment.mission;
  const mission = useRead(missionId === undefined ? undefined : { t: "work.mission", session, id: missionId });
  const from = previewOf(query); // a request page's link names a version, a file and its request [w114e39fb-f2f]
  const [rev, setRev] = useState<number | undefined>(from.rev); // pinned once shown: a newer one is offered, never swapped in under the reader
  const [picked, setPicked] = useState({ rev: from.rev ?? 0, file: from.file ?? 0 });
  const [content, setContent] = useState<{ url: string; is: FileContent }>();
  const [last, setLast] = useState<string>();
  const [note, setNote] = useState<string>();
  const write = useSignal(workWrites).get(last ?? "");
  const tree = useSignal(trees).get(session);
  const shown = data === undefined ? undefined : deliverableOf(data, rev, {
    now: nowMs(), ...(members.data !== undefined ? { members: members.data } : {}), ...(mission.data !== undefined ? { missionTitle: mission.data.mission.title } : {}),
  });
  const view = shown?.view;
  // an approve or change request made here, for the shown version (the intent ends in it): only then is the next one looked up
  const decided = write?.phase === "ok" && last?.endsWith(`:${view?.rev}`) === true;
  const others = useRead(decided ? { t: "work.missions", session } : undefined);
  useEffect(() => { if (view !== undefined && view.rev !== rev) setRev(view.rev); }, [view?.rev]); // also when the linked version does not exist

  const file = view === undefined ? 0 : picked.rev === view.rev && view.files[picked.file] !== undefined ? picked.file : firstFile(view.files);
  const meta = view?.files[file];
  const url = view === undefined ? "" : artifactUrl(session, data!.root, view.rev, file);
  const gone = shown?.gone.includes(file) === true;
  const needsText = meta !== undefined && !gone && TEXT_TYPES.includes(meta.type);
  useEffect(() => {
    if (!needsText) return;
    const stop = new AbortController();
    setContent({ url, is: { state: "loading" } });
    void fetchText(url, fetch, stop.signal).then((is) => { if (!stop.signal.aborted) setContent({ url, is }); });
    return () => stop.abort();
  }, [url, shown?.digest, needsText]);

  const list = deliverablesHref(session, undefined, from.query); // the filtered list the reader came from
  const head = (title: string) => (
    <PageHead crumbs={[{ label: "Deliverables", href: list }, { label: mission.data?.mission.title ?? sanitizeLabel(session) }]} title={title}>
      <Button class="w-back" href={from.req === undefined ? list : `${agentsHref}/${from.req}`} data-testid="deliverable-back">Back</Button>
    </PageHead>
  );
  if (data === undefined || view === undefined) {
    return (
      <WorkPage testid="deliverables-page">
        {head("Deliverable")}
        <Box class="w-empty">
          {data !== undefined ? (
            <>
              <p>Nothing was handed in for this assignment yet.</p>
              <Button href={queueItemHref(session, id)}>Open the assignment</Button>
            </>
          ) : read.error === undefined ? <p role="status">Loading…</p> : (
            <>
              <p dir="auto">{readText(read.error)}</p>
              <Button data-testid="deliverable-retry" onClick={() => retryReads(session)}>Try again</Button>
            </>
          )}
        </Box>
      </WorkPage>
    );
  }

  const root = data.root;
  const worker = shown!.worker;
  const recipients = recipientsOf(worker, members.data);
  const submit = (intent: string, msg: WriteMsg) => { setLast(intent); submitWork(intent, msg); };
  const ask = () => {
    const pane = (worker !== "" && worker !== "lead" ? paneOfName(tree, session, `${session}.${worker}`) : undefined) ?? (worker === "" || worker === "lead" ? leadPaneOf(tree, session) : undefined);
    if (pane === undefined) { setNote(`${view.creator.name} is not running in this session.`); return; }
    setDraft(session, pane, appendDraft(draftOf(session, pane).text, `About ${view.title}, revision ${view.rev}: `)); // a draft only: nothing is sent
    goToAgent(session, pane, false, undefined, true);
  };
  const error = writeText(write) ?? (read.error !== undefined ? readText(read.error) : undefined);
  const next = decided ? nextResult(session, others.data, new Set([id, data.root, ...data.chain.map((c) => c.id)]), from.query) : undefined;
  const lines = [noticeOf(data), note].filter(Boolean).join(" ");
  return (
    <WorkPage testid="deliverables-page">
      {head(view.title)}
      {lines !== "" && <p class="w-note w-said" role="status" data-testid="deliverable-note-line" dir="auto">{lines}</p>}
      <DeliverableViewer evidence={evidenceOf(data, view.rev, members.data)} {...(next !== undefined ? { next } : {})} deliverable={view} file={file} onFile={(i) => setPicked({ rev: view.rev, file: i })}
        {...(meta === undefined ? {} : gone ? { content: { state: "missing" } as const } : !needsText ? { content: { state: "ready" } as const } : content?.url === url ? { content: content.is } : {})}
        fileUrl={(i, download) => artifactUrl(session, root, view.rev, i, download)}
        {...(mission.data?.mission.state === "completed" ? { reopens: true } : {})}
        busy={write?.phase === "sending"} {...(error !== undefined ? { error } : {})} {...(recipients !== undefined ? { recipients } : {})}
        onRevision={(r) => setRev(r)}
        onApprove={() => submit(`approve:${root}:${view.rev}`, { t: "review.approve", session, a: root, rev: view.rev, digest: shown!.digest })}
        onRequestChanges={(words, to) => submit(`changes:${root}:${view.rev}`, { t: "review.changes", session, a: root, rev: view.rev, digest: shown!.digest, note: words, ...(to !== undefined ? { to } : {}) })}
        onAsk={ask}
        review={<>
          <ReviewRequest key={view.rev} session={session} id={root} author={view.creator.name} needed={view.notReviewed === true} rev={view.rev} digest={shown!.digest} />
          <ReleaseBox key={`release-${view.rev}`} session={session} root={root} ids={[root, ...data.chain.map((c) => c.id)]} rev={view.rev} files={data.revisions.find((r) => r.rev === view.rev)!.files} req={from.req} />
        </>}
        {...(missionId !== undefined ? { onMission: () => { location.hash = missionsHref(session, missionId); } } : {})}
        onAssignment={() => { location.hash = queueItemHref(session, root); }} />
    </WorkPage>
  );
}
