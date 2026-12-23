// A relative age with its exact time [lc85 §10]: on hover (title) and on tap (shown beside it). A time that is no date stays plain text.
import { useState } from "preact/hooks";

export function Ago({ at, text }: { at: number | undefined; text: string }) {
  const [open, setOpen] = useState(false);
  const date = new Date(at ?? NaN);
  if (Number.isNaN(date.getTime())) return <>{text}</>;
  const exact = date.toLocaleString();
  return (
    <button type="button" class="ago" title={exact} aria-expanded={open} onClick={() => setOpen(!open)}>
      <time dateTime={date.toISOString()}>{text}</time>{open && ` · ${exact}`}
    </button>
  );
}
