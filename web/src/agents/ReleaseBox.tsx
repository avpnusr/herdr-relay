// [w114e39fb-f2f] Release from the deliverable view of outside work (design 10): the files of the shown version, under its preview.
// Ordinary work has no request in the state and shows nothing.
import type { AgentsReleasable } from "../../../src/shared/agentui.ts";
import { useSignal } from "../useSignal.ts";
import { agents } from "./agentsclient.ts";
import { useRelease } from "./useRelease.tsx";
import { useRequest } from "./useRequest.ts";
import "./agents.css";

export interface ReleaseBoxProps {
  session: string;
  /** The deliverable: its chain's first assignment, and every assignment of the chain. */
  root: string; ids: readonly string[];
  /** The shown version and its files, by the index the server knows them by. */
  rev: number; files: readonly { sha: string; name: string }[];
  /** The request the reader came from: it serves one that is no longer in the state's list. */
  req?: string | undefined;
}

export function ReleaseBox({ session, root, ids, rev, files, req }: ReleaseBoxProps) {
  const { state: s } = useSignal(agents);
  const id = s?.requests.find((r) => r.session === session && r.assignment === root)?.id ?? req;
  const { view: got, noView, ask } = useRequest(id);
  const view = got !== undefined && got.session === session && got.assignment === root ? got : undefined;
  const here = (f: { assignment: string; version: number }): boolean => f.version === rev && ids.includes(f.assignment);
  // only what was previewed: the offer and the preview are two answers of different age, so the content's hash has to agree
  const previewed = (f: AgentsReleasable): boolean => here(f) && files[f.index]?.sha === f.hash;
  const shown = useRelease(view, ask, {
    title: `Release to ${view?.label ?? "the assistant"}`,
    offer: previewed,
    shows: (r) => files.some((f) => f.sha === r.hash && f.name === r.name), // a release of a previewed file, at whatever place it was made
  });
  const left = view?.actions.includes("release") === true && files.some((x, i) =>
    !view.files.some((f) => f.index === i && previewed(f)) && !view.releases.some((r) => r.hash === x.sha && r.name === x.name && r.withdrawnAt === undefined));
  if (noView === undefined && !left && shown.files === undefined && shown.released === undefined && shown.status === undefined) return null;
  return (
    <div class="ag ag-outside" data-testid="deliverable-release">
      {noView !== undefined && (
        <>
          <p class="ag-bad" role="alert">{noView}</p>
          <div class="ag-actions"><button type="button" data-testid="agents-retry" onClick={ask}>Try again</button></div>
        </>
      )}
      {shown.files}
      {left && <p class="ag-note">Some files of this version cannot be released here.</p>}
      {shown.released}
      {shown.status}
    </div>
  );
}
