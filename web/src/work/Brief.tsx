// Earlier versions of an assignment's brief [lc98-f9 R54/R92], newest first; read only when opened. Brief text goes through the Markdown renderer.
import { useState } from "preact/hooks";
import { nowMs } from "../clock.ts";
import { Markdown } from "../Markdown.tsx";
import { fmtWhen } from "../timelinefeed.ts";
import { Button } from "../ui/Button.tsx";
import { useRead } from "./useRead.ts";
import { retryReads } from "./workclient.ts";
import { earlierBriefs, readText } from "./workmap.ts";

function Versions({ session, id }: { session: string; id: string }) {
  const read = useRead({ t: "work.assignment", session, id });
  if (read.data === undefined) {
    return read.error !== undefined ? <p class="w-note" role="status">{readText(read.error)} <Button size="sm" onClick={() => retryReads(session)}>Try again</Button></p>
      : <p class="w-note" role="status">Reading the brief…</p>;
  }
  const old = earlierBriefs(read.data.briefs);
  if (old.length === 0) return <p class="w-note">There is no earlier version.</p>;
  return (
    <>
      {old.map((b) => (
        <section key={b.sha} class="w-version" data-testid="brief-version">
          <h4 class="w-cap">Version of {fmtWhen(b.ts, nowMs())}</h4>
          <Markdown text={b.text} />
        </section>
      ))}
    </>
  );
}

export function BriefVersions({ session, id, name }: { session: string; id: string; name?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details class="w-more" data-testid="brief-versions" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary dir="auto">Earlier versions of the brief{name !== undefined && ` for ${name}`}</summary>
      {open && <Versions session={session} id={id} />}
    </details>
  );
}
