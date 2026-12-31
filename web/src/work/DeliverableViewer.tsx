// The viewer of one deliverable [lc98-f1a]: screenshot 03. Props in, callbacks out: the caller loads the content and builds the URLs (`fileUrl(index)`, never from a file name).
// The content is agent text: text nodes, or Markdown.tsx. No scroll area of its own: the page scrolls and the footer sticks to its lower edge.
import "./work.css";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { PHONE_QUERY } from "../breakpoint.ts";
import { Markdown } from "../Markdown.tsx";
import { Icon } from "../room/Icon.tsx";
import { lockBehind } from "../room/useModalLock.ts";
import { buttonClass } from "../ui/uiview.ts";
import { useMedia } from "../usemedia.ts";
import { diffLines, highlight, langOf } from "./codehl.ts";
import { Choices, FaceImg, StatusTag } from "./parts.tsx";
import type { DeliverableView, FileContent, FileView } from "./types.ts";
import { approveBlock, approveWarnings, HIDDEN_CHARACTERS, reviewTag, tabsOf } from "./viewlogic.ts";
import type { Evidence } from "./workmap.ts";

export interface DeliverableViewerProps {
  deliverable: DeliverableView;
  /** The index of the shown file in `deliverable.files`. */
  file: number;
  onFile(index: number): void;
  /** Of the shown file; undefined = still loading. */
  content?: FileContent;
  fileUrl(index: number, download?: boolean): string;
  busy?: boolean;
  error?: string;
  /** "Request review", of a revision that has none [lc98-f9 R37]. */
  review?: ComponentChildren;
  /** Set when the creator cannot take the work back (gone, leaving): who can. */
  recipients?: readonly { key: string; name: string }[];
  /** The mission is completed: a request for changes opens it again. */
  reopens?: true;
  onRevision(rev: number): void;
  onApprove(): void;
  onRequestChanges(note: string, to?: string): void;
  onAsk(): void;
  onMission?(): void;
  onAssignment?(): void;
  /** Of the shown version. */
  evidence?: Evidence | undefined;
  /** After a confirmed decision: the next result that waits, or "none". */
  next?: { href: string; waiting: number } | "none";
}

const NOTE_MAX = 4000;
const canCopy = (): boolean => typeof navigator !== "undefined" && navigator.clipboard !== undefined;

function Code({ name, text }: { name: string; text: string }) {
  const code = useMemo(() => highlight(text, langOf(name)), [name, text]);
  return (
    <>
      <pre class="w-code" dir="ltr"><code>{code.lines.map((line, i) => <span key={i}>{line.map((t, j) => (t.kind === "plain" ? t.text : <span key={j} class={`w-tk-${t.kind}`}>{t.text}</span>))}{"\n"}</span>)}</code></pre>
      {code.truncated && <p class="w-note">Shortened, download the full file.</p>}
    </>
  );
}

function Diff({ text }: { text: string }) {
  const diff = useMemo(() => diffLines(text), [text]);
  return (
    <>
      <pre class="w-code" dir="ltr"><code>{diff.lines.map((l, i) => <span key={i} class={`w-dl w-dl-${l.kind}`}>{l.text}{"\n"}</span>)}</code></pre>
      {diff.truncated && <p class="w-note">Shortened, download the full file.</p>}
    </>
  );
}

export function Body({ file, content, url, download }: { file: FileView; content: FileContent | undefined; url: string; download: string }) {
  const [broken, setBroken] = useState(false);
  const save = <a class={buttonClass("secondary")} href={download} download>Download</a>;
  if (content?.state === "missing") return <p class="w-state" role="status">File no longer available.</p>;
  if (content?.state === "error") return <div class="w-state" role="alert"><p>The file could not be loaded.</p>{save}</div>;
  if (file.type === "binary") return <div class="w-state"><p>This file type cannot be shown here.</p>{save}</div>;
  if (content === undefined || content.state === "loading") return <p class="w-state" role="status">Loading…</p>;
  if (file.type === "image") {
    return broken ? <div class="w-state" role="status"><p>The image cannot be shown.</p>{save}</div> : <img class="w-shot" src={url} alt={file.name} onError={() => setBroken(true)} />;
  }
  if (file.type === "pdf") {
    return <div class="w-state"><p dir="auto">{file.name}</p><a class={buttonClass("secondary")} href={url} target="_blank" rel="noopener noreferrer">Open in a new tab</a> {save}</div>;
  }
  const text = content.text ?? "";
  return (
    <>
      {HIDDEN_CHARACTERS.test(text) && <p class="w-warn" role="alert" data-testid="deliverable-hidden">This file contains characters that cannot be seen here.</p>}
      {content.shortened === true && <p class="w-note">Shortened, download the full file.</p>}
      {file.type === "markdown" ? <Markdown text={text} copy truncated={content.shortened === true} />
        : file.type === "diff" ? <Diff text={text} />
          : file.type === "code" ? <Code name={file.name} text={text} />
            : <pre class="w-code w-plain" dir="auto">{text}</pre>}
    </>
  );
}

/** Recorded text of an agent or the owner: a text node, three lines until "Show all". */
function Words({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false); // measured: three lines are more words on a wide screen
  const p = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = p.current;
    if (el === null || open) return;
    const seen = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1)); // also fires once at once
    seen.observe(el);
    return () => seen.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={p} class={open ? "w-ev-text" : "w-ev-text is-clamped"} dir="auto">{text}</p>
      {long && <button type="button" class={buttonClass("secondary", "sm")} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</button>}
    </>
  );
}

const INCOMPLETE = "Not shown: the records are incomplete.";

function EvidenceList({ evidence: e }: { evidence: Evidence }) {
  return (
    <section class="w-ev" data-testid="deliverable-evidence" aria-label="Evidence">
      <dl>
        <dt>Requested</dt>
        <dd>{e.request === undefined ? (e.incomplete === true ? INCOMPLETE : "No request text is recorded.") : <Words text={e.request} />}</dd>
        {e.asked !== undefined && (<><dt>You asked for</dt><dd><Words text={e.asked} /></dd></>)}
        <dt>Delivered</dt>
        <dd>
          {e.summary === undefined ? <p class="w-ev-text">No summary was recorded.</p> : e.files > 0 && <Words text={e.summary} />} {/* without files the summary is the document above */}
          <p class="w-note">{e.files === 0 ? "No files" : e.files === 1 ? "1 file" : `${e.files} files`}</p>
          {e.late === true && <p class="w-note">Files added after it was finished</p>}
        </dd>
        <dt>Independent review</dt>
        <dd>
          {e.reviews.length === 0 && (e.incomplete === true ? INCOMPLETE : "No independent review of this version.")}
          {e.reviews.map((r, i) => (r.open === true
            ? <p key={i} class="w-ev-text" dir="auto">Asked {r.name}, no answer yet</p>
            : <div key={i}>
                {r.verdict === undefined ? <p class="w-ev-text" dir="auto">{r.name}: the review ended without a verdict</p> // done, or closed by the owner or the lead
                  : <p class="w-ev-text" dir="auto">{r.name} {r.verdict === "approved" ? "approved" : "asked for changes"}{r.summary !== undefined && ":"}</p>}
                {r.summary !== undefined && <Words text={r.summary} />}
              </div>))}
        </dd>
      </dl>
    </section>
  );
}

export function DeliverableViewer(p: DeliverableViewerProps) {
  const d = p.deliverable;
  const [reply, setReply] = useState<string | undefined>(); // undefined = the feedback box is closed
  const [to, setTo] = useState("");
  const [wide, setWide] = useState(false);
  const [copied, setCopied] = useState("");
  const phone = useMedia(PHONE_QUERY);
  const root = useRef<HTMLElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const index = d.files[p.file] !== undefined ? p.file : 0;
  const file = d.files[index];
  const tag = reviewTag(d.state);
  const block = approveBlock(d);
  const sent = d.history.filter((h) => h.owner === true && h.verdict === "changes").length;
  const recipient = p.recipients === undefined ? undefined : p.recipients.find((r) => r.key === to)?.key ?? p.recipients[0]?.key;
  const nobody = p.recipients !== undefined && recipient === undefined;
  const text = p.content?.state === "ready" ? p.content.text : undefined;
  const warnings = block === undefined && reply === undefined ? approveWarnings(d.state, p.evidence?.reviews ?? []) : [];
  const next = typeof p.next === "object" ? p.next : undefined;
  const nextLink = useRef<HTMLAnchorElement>(null);
  const recipientName = p.recipients === undefined ? d.creator.name : p.recipients.find((r) => r.key === recipient)?.name;

  useEffect(() => setReply(undefined), [d.id, sent]); // our feedback arrived; a refused one keeps the note
  useEffect(() => setCopied(""), [d.id, d.rev, index]);
  useLayoutEffect(() => { if (reply !== undefined) note.current?.focus(); }, [reply === undefined]); // in the tap: iOS opens the keyboard only then
  useLayoutEffect(() => { nextLink.current?.focus(); }, [next === undefined || reply !== undefined]); // the decision button is off now: the focus does not fall to the page
  useLayoutEffect(() => (wide && root.current !== null ? lockBehind(root.current) : undefined), [wide]);

  const copy = () => void navigator.clipboard.writeText(text ?? "").then(() => setCopied("Copied"), () => setCopied("Copy failed"));
  const send = () => {
    const words = (reply ?? "").trim();
    if (words !== "" && p.busy !== true && !nobody) p.onRequestChanges(words, recipient);
  };

  const expand = (
    <button type="button" class="ui-ibtn" data-testid="deliverable-expand" aria-pressed={wide ? "true" : "false"} aria-label={wide ? "Leave the wide view" : "Expand the viewer"} title={wide ? "Leave the wide view" : "Expand the viewer"} onClick={() => setWide(!wide)}>
      <Icon name={wide ? "restore" : "expand"} />
    </button>
  );
  // on a phone only the verdict sticks to the lower edge: two stuck rows left the document too little room [lc98-f11]
  const elsewhere = (
    <>
      {p.onMission !== undefined && <button type="button" class={buttonClass("secondary")} data-testid="deliverable-mission" onClick={p.onMission}>Mission</button>}
      {p.onAssignment !== undefined && <button type="button" class={buttonClass("secondary")} data-testid="deliverable-assignment" onClick={p.onAssignment}>Assignment</button>}
      <button type="button" class={buttonClass("secondary")} data-testid="deliverable-ask" onClick={p.onAsk}>Ask a question</button>
    </>
  );

  return (
    <article class={wide ? "w-box w-viewer w-wide" : "w-box w-viewer"} ref={root} data-testid="deliverable-viewer" aria-label={d.title}
      onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape" && wide) { e.stopPropagation(); setWide(false); } }}>
      <header class="w-by">
        <FaceImg face={{ file: d.creator.avatar }} />
        <div>
          <b dir="auto">{d.creator.name} · {d.creator.role}</b>
          <small dir="auto">{d.context}</small>
        </div>
        <StatusTag tone={tag.tone}>{tag.word}</StatusTag>
        {d.notReviewed === true && <StatusTag tone="attention">Not reviewed</StatusTag>}
        {(!phone || file === undefined) && expand}
      </header>

      {d.newest > 1 && (
        <div class="w-revs">
          <label class="w-field w-inline">
            Version
            <select data-testid="deliverable-revision" value={String(d.rev)} onChange={(e) => p.onRevision(Number((e.currentTarget as HTMLSelectElement).value))}>
              {Array.from({ length: d.newest }, (_, i) => d.newest - i).map((r) => <option key={r} value={String(r)}>{r === d.newest ? `${r} (newest)` : r}</option>)}
            </select>
          </label>
          {d.newest > d.rev && (
            <p class="w-newer" role="status">A newer version exists. <button type="button" class={buttonClass("secondary", "sm")} data-testid="deliverable-newest" onClick={() => p.onRevision(d.newest)}>Show version {d.newest}</button></p>
          )}
        </div>
      )}

      {d.files.length > 0 && <Choices variant="files" label="Files" testid="deliverable-file" value={String(index)} onChange={(id) => p.onFile(Number(id))} options={tabsOf(d.files).map((t) => ({ id: String(t.index), label: t.label, icon: t.icon }))} />}

      <section class="w-doc">
        {file === undefined && p.evidence?.summary !== undefined && <p class="w-ev-text" dir="auto">{p.evidence.summary}</p>}
        {file === undefined ? <p class="w-state">No files were handed in with this version.</p> : (
          <>
            <div class="w-doc-head">
              <p class="w-note" dir="auto">{file.name}</p>
              <span class="w-note" role="status">{copied}</span>
              {text !== undefined && canCopy() && <button type="button" class={buttonClass("secondary", "sm")} data-testid="deliverable-copy" onClick={copy}>Copy</button>}
              {p.content?.state !== "missing" && <a class={buttonClass("secondary", "sm")} data-testid="deliverable-download" href={p.fileUrl(index, true)} download>Download</a>}
              {phone && expand}
            </div>
            {file.copied !== undefined && <p class="w-note" data-testid="deliverable-copied">{file.copied}</p>}
            <Body key={`${d.id}/${d.rev}/${index}`} file={file} content={p.content} url={p.fileUrl(index)} download={p.fileUrl(index, true)} />
          </>
        )}
      </section>

      {d.history.length > 0 && (
        <details class="w-more" data-testid="deliverable-history">
          <summary>Review history ({d.history.length})</summary>
          <ul class="w-history">
            {d.history.map((h, i) => (
              <li key={i}>
                <b dir="auto">{h.by}</b> {h.verdict === "approved" ? "approved" : "asked for changes to"} version {h.rev} <small>{h.when}</small>
                {h.note !== undefined && <p dir="auto">{h.note}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {p.review}
      {phone && <div class="w-foot">{elsewhere}</div>}
      {p.evidence !== undefined && <EvidenceList key={`${d.id}/${d.rev}`} evidence={p.evidence} />}

      <footer class="w-actions">
        {reply !== undefined && (
          <>
            {p.recipients !== undefined && (
              <label class="w-field">
                <span dir="auto">{d.creator.name} cannot take this back. Send it to</span>
                <select data-testid="deliverable-recipient" value={recipient ?? ""} onChange={(e) => setTo((e.currentTarget as HTMLSelectElement).value)}>
                  {p.recipients.map((r) => <option key={r.key} value={r.key}>{r.name}</option>)}
                </select>
              </label>
            )}
            <label class="w-field">
              <span dir="auto">{p.recipients === undefined ? `Feedback for ${d.creator.name}` : "Feedback"}</span>
              <textarea ref={note} rows={3} data-testid="deliverable-note" maxLength={NOTE_MAX} value={reply} onInput={(e) => setReply((e.currentTarget as HTMLTextAreaElement).value)} />
            </label>
            {p.reopens && <p class="w-note" id="w-reopens" data-testid="deliverable-reopens">This reopens the mission.</p>}
            {!nobody && <p class="w-note" id="w-sends" dir="auto">This queues a new task for {recipientName} and uses model time. Only a question? Use Ask a question.</p>}
            {(nobody || reply.trim() === "") && <p class="w-note">{nobody ? "Nobody in the team can take this on right now." : "Add your feedback first."}</p>}
          </>
        )}
        {p.error !== undefined && <p class="w-bad" role="alert" data-testid="deliverable-error" dir="auto">{p.error}</p>}
        {block !== undefined && reply === undefined && <p class="w-note" id="w-approve-why">{block}</p>}
        {warnings.length > 0 && <div id="w-approve-warn" data-testid="deliverable-warning">{warnings.map((w) => <p key={w} class="w-note" dir="auto">{w}</p>)}</div>}
        {p.next === "none" && <p class="w-note" role="status">No other result is waiting.</p>}
        <div class="w-foot">
          {!phone && elsewhere}
          <button type="button" class={buttonClass("secondary")} data-testid="deliverable-changes" disabled={d.state === "working"} onClick={() => setReply(reply === undefined ? "" : undefined)}>{reply === undefined ? "Request changes" : "Cancel"}</button>
          {reply === undefined
            ? <button type="button" class={buttonClass(next === undefined ? "primary" : "secondary")} data-testid="deliverable-approve" disabled={p.busy === true || block !== undefined} aria-describedby={block !== undefined ? "w-approve-why" : warnings.length > 0 ? "w-approve-warn" : undefined} onClick={p.onApprove}>Approve</button>
            : <button type="button" class={buttonClass("primary")} data-testid="deliverable-send" aria-describedby={p.reopens ? "w-sends w-reopens" : "w-sends"} disabled={p.busy === true || nobody || reply.trim() === ""} onClick={send}>Send and queue rework</button>}
          {next !== undefined && reply === undefined && <a ref={nextLink} class={buttonClass("primary")} data-testid="deliverable-next" href={next.href}>Next result ({next.waiting} waiting)</a>}
        </div>
      </footer>
    </article>
  );
}
