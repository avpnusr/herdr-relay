// The building blocks of the Missions, Deliverables and Activity screens [lc98-f0]. Every string a caller passes may be herdr or agent text: rendered as text nodes only.
import "./work.css";
import type { ComponentChildren } from "preact";
import { Icon } from "../room/Icon.tsx";
import type { IconName } from "../room/icons.ts";
import { agentsHref } from "../route.ts";
import { avatarUrl } from "../room/personas.ts";

/** A person's art file (`personaFor(...)`, or `{ file: avatar }` for a former member). */
export interface Face { file: string }

/** Where outside work came from [w114e39fb-f9]: a link to its request. The label is hostile: a text node, cut by the stylesheet. */
export function FromChip({ ext }: { ext: { request: string; label: string } }) {
  return <a class="w-from" data-testid="from-assistant" href={`${agentsHref}/${ext.request}`}><span>From <bdi>{ext.label}</bdi></span></a>;
}

export function WorkPage({ testid, children }: { testid: string; children: ComponentChildren }) {
  return <div class="main-area w-page" data-testid={testid}>{children}</div>;
}

export function PageHead({ crumbs, title, children }: { crumbs: { label: string; href?: string }[]; title: string; children?: ComponentChildren }) {
  return (
    <header class="w-head">
      <div>
        <ol class="w-cap w-crumbs" aria-label="Breadcrumb">
          {crumbs.map((c, i) => <li key={i} dir="auto">{c.href === undefined ? c.label : <a href={c.href}>{c.label}</a>}</li>)}
        </ol>
        <h2 dir="auto">{title}</h2>
      </div>
      {children}
    </header>
  );
}

export function Box({ class: extra, testid, children }: { class?: string; testid?: string; children: ComponentChildren }) {
  return <div class={extra === undefined ? "w-box" : `w-box ${extra}`} data-testid={testid}>{children}</div>;
}

/** Decorative: the name is always written next to it. */
export function FaceImg({ face, size = "md" }: { face: Face; size?: "sm" | "md" | "lg" }) {
  return <img class={`w-face w-${size}`} data-av={face.file} src={avatarUrl(face)} alt="" draggable={false} />;
}

export function Hero({ face, cap, title, testid, class: extra, children }: { face: Face; cap?: string; title: string; testid?: string; class?: string; children?: ComponentChildren }) {
  return (
    <Box class={extra === undefined ? "w-hero" : `w-hero ${extra}`} {...(testid !== undefined ? { testid } : {})}>
      <FaceImg face={face} size="lg" />
      <div>
        {cap !== undefined && <p class="w-cap" dir="auto">{cap}</p>}
        <h3 dir="auto">{title}</h3>
        {children !== undefined && <div class="w-hero-text">{children}</div>}
      </div>
    </Box>
  );
}

export type StatusTone = "done" | "pending" | "attention" | "neutral";

/** The words are required: a state is never colour alone. */
export function StatusTag({ tone, children }: { tone: StatusTone; children: ComponentChildren }) {
  return <span class={`w-tag w-tag-${tone}`}>{children}</span>;
}

/** Nothing when the total is unknown or zero: no invented progress. */
export function ProgressTrack({ done, total, label }: { done: number; total: number; label: string }) {
  if (!(total > 0)) return null;
  return <progress class="w-track" value={Math.min(Math.max(done, 0), total)} max={total} aria-label={label} />;
}

/** Avatar and name, "+n" for the others. On a narrow phone the name is for screen readers only. */
export function OwnerCell({ face, name, more = 0 }: { face?: Face; name: string; more?: number }) {
  return (
    <span class="w-owner">
      {face !== undefined && <FaceImg face={face} size="sm" />}
      <span class={face !== undefined ? "w-owner-name" : undefined} dir="auto">{name}</span>
      {more > 0 && <span>+{more}</span>}
    </span>
  );
}

/** One pressed button of a few: `segmented` (views), `pills` (filters) or `files` (the tabs of a deliverable). */
export function Choices<T extends string>({ variant, label, options, value, onChange, testid }: {
  variant: "segmented" | "pills" | "files"; label: string; options: readonly { id: T; label: string; icon?: IconName }[]; value: T; onChange(id: T): void; testid?: string;
}) {
  return (
    <div class={`w-choices w-${variant}`} role="group" aria-label={label} data-testid={testid}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value ? "true" : "false"} data-testid={testid === undefined ? undefined : `${testid}-${o.id}`} onClick={() => onChange(o.id)}>
          {o.icon !== undefined && <Icon name={o.icon} />}
          <span dir="auto">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/** The footer of a box: secondary buttons first, the primary one last (ui/Button). */
export function ActionFoot({ children }: { children: ComponentChildren }) {
  return <footer class="w-foot">{children}</footer>;
}
