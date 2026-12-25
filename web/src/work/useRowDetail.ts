// What an opened row shows of `work.assignment` [lc98-f10 r12-2]: list answers carry no brief texts and no messages. One read per part, held while the row is open.
import { nowMs } from "../clock.ts";
import { useSignal } from "../useSignal.ts";
import type { AssignmentView } from "./types.ts";
import { useHeld } from "./useRead.ts";
import { readOf, workReads, type ReadError } from "./workclient.ts";
import { rowDetail } from "./workmap.ts";

export function useRowDetail(session: string | undefined, row: AssignmentView, open: boolean): ReturnType<typeof rowDetail> & { pending: boolean; error: ReadError | undefined } {
  const asks = session !== undefined && open ? row.parts.map((p) => ({ t: "work.assignment" as const, session, id: p.id })) : [];
  useHeld(asks);
  const reads = useSignal(workReads);
  const got = asks.map((a) => readOf<"work.assignment">(reads, a));
  return {
    ...rowDetail(got.map((g) => g.data), nowMs()),
    pending: got.some((g) => g.data === undefined && g.error === undefined),
    error: got.find((g) => g.data === undefined && g.error !== undefined)?.error,
  };
}
