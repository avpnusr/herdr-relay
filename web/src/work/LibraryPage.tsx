// #/s/<s>/deliverables [lc98-f3]: the library. Filters and search live in the address; a row opens the viewer (screenshot 03) with the same query, so Back returns to this list.
import { useEffect, useRef, useState } from "preact/hooks";
import { sanitizeLabel } from "../../../src/shared/text.ts";
import { WORK_FILE_TYPES, WORK_SEARCH_MAX, type WorkDeliverableFilter, type WorkDeliverableSummary } from "../../../src/shared/workproto.ts";
import { nowMs } from "../clock.ts";
import { Icon } from "../room/Icon.tsx";
import { deliverablesHref, roomQueueHref } from "../route.ts";
import { fmtWhen } from "../timelinefeed.ts";
import { Button } from "../ui/Button.tsx";
import { useSignal } from "../useSignal.ts";
import { askFor, filterCount, filtersQuery, olderThanFrom, parseFilters, reviewStateOf, shownItems, type Filters, type LibraryAsk } from "./library.ts";
import { Box, Choices, FaceImg, PageHead, StatusTag, WorkPage } from "./parts.tsx";
import { useHeld, useRead } from "./useRead.ts";
import { TYPE_LABEL, reviewTag } from "./viewlogic.ts";
import { readOf, retryReads, workReads } from "./workclient.ts";
import { copiedText, readText } from "./workmap.ts";

const ORDER: readonly WorkDeliverableFilter[] = ["all", "ready", "in_review", "changes", "approved", "none", "working"]; // design 3.4
const STATES = ORDER.map((id) => ({ id, label: id === "all" ? "All" : id === "working" ? "Still working" : reviewTag(id).word }));

function Row({ session, query, item, mission }: { session: string; query: string; item: WorkDeliverableSummary; mission: string | undefined }) {
  const tag = reviewTag(reviewStateOf(item));
  const late = item.files.find((f) => f.late !== undefined)?.late;
  return (
    <li>
      <a class="w-card" href={deliverablesHref(session, item.id, query)} data-testid="deliverable-row">
        <span class="w-card-head"><b dir="auto">{item.title}</b><StatusTag tone={tag.tone}>{tag.word}</StatusTag></span>
        <span class="w-card-people">
          <span class="w-owner"><FaceImg face={{ file: item.workerAvatar }} size="sm" /><span dir="auto">{item.workerName} · {item.workerRole}</span></span>
          <span class="w-card-progress">{fmtWhen(item.ts, nowMs())}</span>
        </span>
        <span class="w-card-facts">
          {item.notReviewed === true && <StatusTag tone="attention">Not reviewed</StatusTag>}
          {mission !== undefined && <span dir="auto">{mission}</span>}
          <span>Version {item.rev}</span>
          <span>{item.fileCount} {item.fileCount === 1 ? "file" : "files"}</span>
          {late !== undefined && <span>{copiedText(late, nowMs())}</span>}
        </span>
      </a>
    </li>
  );
}

function Select({ name, label, value, options, onChange }: { name: string; label: string; value: string | undefined; options: ReadonlyMap<string, string>; onChange(v: string | undefined): void }) {
  return (
    <label class="w-field">
      {label}
      <select data-testid={`deliverable-by-${name}`} value={value ?? ""} onChange={(e) => onChange((e.currentTarget as HTMLSelectElement).value || undefined)}>
        <option value="">All</option>
        {[...options].map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        {value !== undefined && !options.has(value) && <option value={value}>{value}</option>}
      </select>
    </label>
  );
}

export function LibraryPage({ session, query }: { session: string; query?: string | undefined }) {
  const f = parseFilters(query);
  const current = filtersQuery(f);
  const latest = useRef(f);
  latest.current = f;
  const set = (patch: Filters) => location.replace(deliverablesHref(session, undefined, filtersQuery({ ...latest.current, ...patch })));

  // typing goes to the address after a pause; the address changing from elsewhere (Clear, Back) goes to the box
  const [text, setText] = useState(f.q ?? "");
  const sentQ = useRef(f.q);
  useEffect(() => { if (f.q !== sentQ.current) { sentQ.current = f.q; setText(f.q ?? ""); } }, [f.q]);
  useEffect(() => {
    const q = parseFilters(filtersQuery({ q: text })).q;
    if (q === sentQ.current) return;
    const t = setTimeout(() => { sentQ.current = q; set({ q }); }, 300);
    return () => clearTimeout(t);
  }, [text]);

  const [asked, setAsked] = useState({ of: current, pages: 1 });
  const reads = useSignal(workReads);
  const asks: LibraryAsk[] = [];
  let before: number | undefined;
  for (let i = 0; i < (asked.of === current ? asked.pages : 1); i++) {
    const ask = askFor(session, f, before);
    asks.push(ask);
    const data = readOf<"work.deliverables">(reads, ask).data;
    if (data?.more !== true || data.items.length === 0 || olderThanFrom(data.items, f)) break;
    before = data.items.at(-1)!.ts;
  }
  useHeld(asks);
  const pages = asks.map((a) => readOf<"work.deliverables">(reads, a));
  const first = pages[0]!, last = pages.at(-1)!;
  const missions = useRead({ t: "work.missions", session });
  const team = useRead({ t: "work.members", session });

  const items = shownItems(pages.map((p) => p.data?.items ?? []), f);
  const older = last.data?.more === true && !olderThanFrom(last.data.items, f);
  const error = pages.find((p) => p.error !== undefined)?.error;
  const notice = first.data?.notice ?? (first.data !== undefined && error !== undefined ? readText(error) : undefined);
  const filtered = current !== "";
  const titles = new Map(missions.data?.missions.map((m) => [m.id, m.title]));
  const loaded = pages.flatMap((p) => p.data?.items ?? []);
  const assignments = new Map([...(missions.data?.assignments ?? []), ...loaded].map((a) => [a.id, a.title]));
  const lead = team.data?.lead;
  const agents = new Map<string, string>([
    ...(lead !== undefined ? [["lead", lead.name] as const] : []),
    ...(team.data?.members.map((m) => [m.key, m.name] as const) ?? []),
    ...loaded.map((i) => [i.worker, i.workerName] as const), // former teammates too
  ]);
  const count = filterCount(f);
  const [openFilters] = useState(count > 0);

  return (
    <WorkPage testid="deliverables-page">
      <PageHead crumbs={[{ label: sanitizeLabel(session) }]} title="Deliverables" />
      {first.error !== "unavailable" && (
        <>
          <label class="w-search">
            <Icon name="search" />
            <span class="sr-only">Search deliverables</span>
            <input type="search" data-testid="deliverable-search" placeholder="Search deliverables" autocomplete="off" maxLength={WORK_SEARCH_MAX} value={text} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} />
          </label>
          <Choices<WorkDeliverableFilter> variant="pills" label="Review status" testid="deliverable-state" options={STATES} value={f.state ?? "all"} onChange={(id) => set({ state: id === "all" ? undefined : id })} />
          <details class="w-more" data-testid="deliverable-filters" open={openFilters}>
            <summary>More filters{count > 0 ? ` (${count})` : ""}</summary>
            <div class="w-filter-grid">
              <Select name="mission" label="Mission" value={f.mission} options={titles} onChange={(mission) => set({ mission })} />
              <Select name="assignment" label="Assignment" value={f.assignment} options={assignments} onChange={(assignment) => set({ assignment })} />
              <Select name="agent" label="Agent" value={f.member} options={agents} onChange={(member) => set({ member })} />
              <Select name="type" label="File type" value={f.type} options={new Map(WORK_FILE_TYPES.map((t) => [t, TYPE_LABEL[t]]))} onChange={(type) => set({ type: type as Filters["type"] })} />
              {(["from", "to"] as const).map((k) => (
                <label class="w-field" key={k}>
                  {k === "from" ? "From" : "To"}
                  <input type="date" data-testid={`deliverable-by-${k}`} value={f[k] ?? ""} onChange={(e) => set({ [k]: (e.currentTarget as HTMLInputElement).value || undefined })} />
                </label>
              ))}
            </div>
          </details>
        </>
      )}
      {filtered && <p class="w-clear"><Button size="sm" data-testid="deliverable-clear" onClick={() => { sentQ.current = undefined; setText(""); location.replace(deliverablesHref(session)); }}>Clear filters</Button></p>}
      {notice !== undefined && <p class="w-note" dir="auto">{notice}</p>}
      {first.data === undefined ? (
        <Box class="w-empty">
          {first.error === undefined ? <p role="status">Loading deliverables…</p> : (
            <>
              <p dir="auto">{readText(first.error)}</p>
              <Button data-testid="deliverable-retry" onClick={() => retryReads(session)}>Try again</Button>
            </>
          )}
        </Box>
      ) : items.length === 0 ? (
        <Box class="w-empty" testid="deliverable-none">
          {filtered ? <p>{older ? "Nothing matches in what is loaded." : "Nothing matches."}</p> : (
            <>
              <p>No deliverables yet.</p>
              <p>Files that agents hand in show up here. Reports of finished tasks are also listed by file name in the Worker queue.</p>
              <Button href={roomQueueHref(session)}>Open worker queue</Button>
            </>
          )}
        </Box>
      ) : <ul class="w-cards">{items.map((i) => <Row key={i.id} session={session} query={current} item={i} mission={i.mission === undefined ? undefined : titles.get(i.mission)} />)}</ul>}
      {last.data === undefined && first.data !== undefined && (last.error === undefined
        ? <p class="w-note" role="status">Loading older…</p>
        : <p class="w-note" role="status">{readText(last.error)} <Button size="sm" onClick={() => retryReads(session)}>Try again</Button></p>)}
      {older && <p class="w-older"><Button data-testid="deliverable-older" onClick={() => setAsked({ of: current, pages: asks.length + 1 })}>Older</Button></p>}
    </WorkPage>
  );
}
