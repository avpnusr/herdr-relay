// The mission index [lc98-f2a]: a compact searchable list. Props in: no ws, no store. Every string may be herdr or agent text.
import "./work.css";
import { useState } from "preact/hooks";
import { Icon } from "../room/Icon.tsx";
import { Button } from "../ui/Button.tsx";
import { MISSION_FILTERS, STATUS_TAGS, barTotal, blockerLine, filterMissions, progressText, type MissionFilter } from "./missionlogic.ts";
import { Box, Choices, FaceImg, PageHead, ProgressTrack, StatusTag, WorkPage } from "./parts.tsx";
import type { MissionCard } from "./types.ts";

export interface MissionListProps {
  /** The team or session name, for the breadcrumb. */
  team: string;
  missions: readonly MissionCard[];
  loading?: boolean;
  /** Why there are no missions to show at all (container session, history unreadable). */
  unavailable?: string;
  /** E.g. "Only the newest 200 missions are shown." */
  notice?: string;
  onNew?(): void;
}

const BLOCKERS_SHOWN = 2;
const PEOPLE_SHOWN = 6;
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

function Card({ m }: { m: MissionCard }) {
  const tag = STATUS_TAGS[m.status];
  const extra = m.participants.length - PEOPLE_SHOWN;
  return (
    <li>
      <a class="w-card" href={m.href} data-testid="mission-card">
        <span class="w-card-head"><b dir="auto">{m.title}</b><StatusTag tone={tag.tone}>{tag.label}</StatusTag></span>
        <span class="w-card-objective" dir="auto">{m.objective}</span>
        <span class="w-card-people">
          <span class="w-owner"><FaceImg face={{ file: m.lead.avatar }} size="sm" /><span dir="auto">{m.lead.name} leads</span></span>
          {m.participants.length > 0 && (
            <span class="w-stack">
              {m.participants.slice(0, PEOPLE_SHOWN).map((p, i) => <FaceImg key={i} face={{ file: p.avatar }} size="sm" />)}
              {extra > 0 && <span aria-hidden="true">+{extra}</span>}
              <span class="sr-only" dir="auto">Participants: {m.participants.map((p) => p.name).join(", ")}</span>
            </span>
          )}
          <span class="w-card-progress">{progressText(m.progress)}</span>
        </span>
        <ProgressTrack done={m.progress.completed} total={barTotal(m.progress)} label={`Progress of ${m.title}`} />
        <span class="w-card-facts">
          {m.decisions > 0 && <span class="w-warn">{plural(m.decisions, "pending decision")}</span>}
          {m.blockers.slice(0, BLOCKERS_SHOWN).map((b, i) => <span key={i} class="w-warn" dir="auto">{blockerLine(b)}</span>)}
          {m.blockers.length > BLOCKERS_SHOWN && <span class="w-warn">+{m.blockers.length - BLOCKERS_SHOWN} more blocked</span>}
          <span>{plural(m.deliverables, "deliverable")}</span>
        </span>
        <span class="w-card-update" dir="auto">{m.update === undefined ? "Nothing has been recorded yet" : `${m.update.text} · ${m.update.when}`}</span>
      </a>
    </li>
  );
}

export function MissionList({ team, missions, loading = false, unavailable, notice, onNew }: MissionListProps) {
  const [filter, setFilter] = useState<MissionFilter>("all");
  const [query, setQuery] = useState("");
  const shown = filterMissions(missions, filter, query);
  const ready = !loading && unavailable === undefined;
  return (
    <WorkPage testid="missions-page">
      <PageHead crumbs={[{ label: team }]} title="Missions">
        {ready && onNew !== undefined && <Button data-testid="mission-new" onClick={onNew}><Icon name="plus" />New mission</Button>}
      </PageHead>
      {loading && <Box class="w-empty"><p role="status">Loading missions…</p></Box>}
      {!loading && unavailable !== undefined && <Box class="w-empty"><p dir="auto">{unavailable}</p></Box>}
      {ready && missions.length === 0 && (
        <Box class="w-empty" testid="mission-empty">
          <p>No missions yet.</p>
          <p>A mission collects the assignments for one larger goal. Start one here or when you assign work.</p>
        </Box>
      )}
      {ready && missions.length > 0 && (
        <>
          <Choices<MissionFilter> variant="pills" label="Show" testid="mission-filter" options={MISSION_FILTERS} value={filter} onChange={setFilter} />
          <label class="w-search">
            <Icon name="search" />
            <span class="sr-only">Search missions by title or objective</span>
            <input type="search" data-testid="mission-search" placeholder="Search missions" autocomplete="off" value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
          </label>
          {notice !== undefined && <p class="w-note" dir="auto">{notice}</p>}
          {shown.length === 0 ? (
            <Box class="w-empty" testid="mission-none">
              <p>No mission matches.</p>
              <Button data-testid="mission-show-all" onClick={() => { setFilter("all"); setQuery(""); }}>Show all</Button>
            </Box>
          ) : <ul class="w-cards">{shown.map((m) => <Card key={m.id} m={m} />)}</ul>}
        </>
      )}
    </WorkPage>
  );
}
