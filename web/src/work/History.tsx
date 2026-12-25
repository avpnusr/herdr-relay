// The records of one assignment [lc98-f8 R99]: the Activity entry folds them, the addressed row of the queue page shows them. Text nodes only.
import { nowMs } from "../clock.ts";
import { Button } from "../ui/Button.tsx";
import type { WorkHistoryEntry } from "../../../src/shared/workproto.ts";
import { useRead } from "./useRead.ts";
import { retryReads } from "./workclient.ts";
import { historyLine, readText } from "./workmap.ts";

export function HistoryList({ history, nameOf }: { history: readonly WorkHistoryEntry[]; nameOf(key: string): string | undefined }) {
  return <ul class="w-lines">{history.map((h, i) => <li key={i} dir="auto">{historyLine(h, nameOf, nowMs())}</li>)}</ul>;
}

export function RecordHistory({ session, id, nameOf }: { session: string; id: string; nameOf(key: string): string | undefined }) {
  const read = useRead({ t: "work.assignment", session, id });
  const data = read.data;
  return (
    <section class="w-sec" data-testid="assignment-history">
      <h4 class="w-cap">History{data?.more === true ? " (the newest)" : ""}</h4>
      {data !== undefined ? (data.history.length === 0 ? <p class="w-note">Nothing is recorded yet.</p> : <HistoryList history={data.history} nameOf={nameOf} />)
        : read.error !== undefined ? <p class="w-note" role="status">{readText(read.error)} <Button size="sm" onClick={() => retryReads(session)}>Try again</Button></p>
          : <p class="w-note" role="status">Reading the history…</p>}
    </section>
  );
}
