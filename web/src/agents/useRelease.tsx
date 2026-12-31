// [w114e39fb-f2f] Release and withdraw of one request's files (design 10): the request page lists all of them, the deliverable view the shown version.
import { useEffect, useState } from "preact/hooks";
import { AGENTS_RELEASES_MAX, type AgentsReleasable, type AgentsReleased, type AgentsRequestMsg } from "../../../src/shared/agentui.ts";
import { previewHref, sizeText, timeText } from "./agentslogic.ts";
import { opStatus, useOp } from "./useOp.ts";

type Place = { assignment: string; version: number; index: number };
const place = (f: Place): string => `${f.assignment}/${f.version}/${f.index}`;
/** The same file wherever its version has moved: a late hand-in renumbers versions, the bytes and the name stay [w114e39fb-f10]. */
const same = (a: { hash: string; name: string }, b: { hash: string; name: string }): boolean => a.hash === b.hash && a.name === b.name;

export const readStatus = (op: ReturnType<typeof useOp>) => (op.code === "changed"
  ? <p class="ag-bad" role="alert">This changed meanwhile. Read it again, then decide.</p>
  : opStatus(op));

/** `offer` and `shows` narrow the offered and the released files; `link`: each file gets a link to its preview in Deliverables. */
export function useRelease(v: AgentsRequestMsg | undefined, ask: () => void, { title, offer, shows, link }: { title: string; offer?: (f: AgentsReleasable) => boolean; shows?: (r: AgentsReleased) => boolean; link?: true }) {
  const give = useOp(), take = useOp(); // two, so a Withdraw does not lose the release's answer
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [problem, setProblem] = useState<string>();
  for (const op of [give, take]) useEffect(() => { if (op.done || op.code === "changed") ask(); }, [op.done, op.code]);
  useEffect(() => { if (give.done) setTicked({}); }, [give.done]);
  if (v === undefined) return { files: undefined, released: undefined, status: undefined };

  const releases = shows === undefined ? v.releases : v.releases.filter(shows);
  // a file that is out has no tick box, and a tick stored before it went out is not sent again
  const out = v.releases.filter((r) => r.withdrawnAt === undefined);
  const offered = offer === undefined ? v.files : v.files.filter(offer);
  const open = v.actions.includes("release") ? offered.filter((f) => !out.some((r) => same(r, f))) : [];
  /** Where a released file is now; undefined: the files do not list it. */
  const now = (r: AgentsReleased): AgentsReleasable | undefined => v.files.find((f) => same(f, r) && place(f) === place(r)) ?? v.files.find((f) => same(f, r));
  const key = (f: AgentsReleasable): string => `${place(f)}/${f.hash}`; // a replaced file loses its tick
  const release = () => {
    const files = open.filter((f) => ticked[key(f)] === true).map(({ assignment, version, index, hash }) => ({ assignment, version, index, hash }));
    if (files.length === 0 || files.length > AGENTS_RELEASES_MAX) { setProblem(files.length === 0 ? "Tick at least one file." : `At most ${AGENTS_RELEASES_MAX} files at once.`); return; }
    setProblem(undefined);
    give.run((op) => ({ t: "agents.release", op, id: v.id, rev: v.rev, files }));
  };
  const preview = (f: AgentsReleasable) => link
    && <a href={previewHref(v.session, v.assignment ?? f.assignment, f.version, f.index, v.id)} aria-label={`Preview: ${f.name}`}>Preview</a>;

  const files = open.length === 0 ? undefined : (
    <div class="ag-block ag-release">
      <h3>{title}</h3>
      <p class="ag-note">Nothing is released by itself. The assistant can download what you release.</p>
      <ul class="ag-files">
        {open.map((f) => (
          <li key={key(f)} class="ag-tick">
            <label class="ag-tick">
              <input type="checkbox" checked={ticked[key(f)] === true} onChange={(e) => { setProblem(undefined); setTicked({ ...ticked, [key(f)]: (e.target as HTMLInputElement).checked }); }} />
              <span dir="auto">{f.name} <small>version {f.version} · {sizeText(f.size)}</small></span>
            </label>
            {preview(f)}
          </li>
        ))}
      </ul>
      <div class="ag-actions"><button type="button" data-testid="agents-release" disabled={give.waiting} onClick={release}><span>Release to <bdi>{v.label ?? "the assistant"}</bdi></span></button></div>
    </div>
  );
  const released = releases.length === 0 ? undefined : (
    <div class="ag-block">
      <h3>Released</h3>
      <ul class="ag-files">
        {releases.map((r) => {
          const at = now(r);
          return (
            <li key={r.artifactId} class="ag-tick">
              <span dir="auto">{r.name} <small>version {at?.version ?? r.version} · {sizeText(r.size)} · {r.withdrawnAt === undefined ? `released ${timeText(r.releasedAt)}` : `Withdrawn ${timeText(r.withdrawnAt)}`}</small></span>
              {at !== undefined && preview(at)}
              {r.withdrawnAt === undefined && <button type="button" data-testid={`agents-withdraw-${r.artifactId}`} aria-label={`Withdraw: ${r.name}`} onClick={() => take.run((op) => ({ t: "agents.unrelease", op, id: v.id, artifact: r.artifactId }))}>Withdraw</button>}
            </li>
          );
        })}
      </ul>
      <p class="ag-note">Withdraw stops further downloads, not copies already taken.</p>
    </div>
  );
  const status = problem === undefined && !give.problem && !give.done && !give.waiting && !take.problem && !take.done && !take.waiting ? undefined : (
    <>
      {problem !== undefined && <p class="ag-bad" role="alert">{problem}</p>}
      {readStatus(give)}
      {readStatus(take)}
    </>
  );
  return { files, released, status };
}
