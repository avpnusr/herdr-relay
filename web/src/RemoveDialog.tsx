// [lc94-p12] "Remove from team": what the member holds right now, then the choice. The confirm button names the member. State: memberremove.ts.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { appendDraft, draftOf, setDraft } from "./composer.ts";
import { CODE_TEXT, leadPaneFor, refusalText } from "./memberadd.ts";
import { closeRemove, moveTargets, offerOf, reassignLine, recheck, removing, sendRemove, setMoveTo, type Facts, type Removing } from "./memberremove.ts";
import { members, requestMembers } from "./members.ts";
import { avatarUrl } from "./room/personas.ts";
import { roleLine } from "./room/rolelabel.ts";
import { lockBehind } from "./room/useModalLock.ts";
import { connection, trees } from "./store.ts";
import { useSignal } from "./useSignal.ts";
import { roomQueueHref } from "./route.ts";

const STATUS: Record<Facts["status"], string> = { joining: "Joining", idle: "Available", done: "Finished", working: "Working", blocked: "Blocked", unknown: "Status unknown", gone: "Offline, pi is not running" };

export function RemoveDialog() {
  const r = useSignal(removing);
  return r === undefined ? null : <Dialog r={r} />;
}

function Dialog({ r }: { r: Removing }) {
  const state = useSignal(members).get(r.session);
  const tree = useSignal(trees).get(r.session);
  const up = useSignal(connection) === "up";
  const [drafted, setDrafted] = useState(false);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const release = root.current === null ? undefined : lockBehind(root.current);
    root.current?.querySelector<HTMLElement>('[role="dialog"]')?.focus(); // never on the button that removes
    return () => {
      release?.();
      (opener?.isConnected ? opener : document.querySelector<HTMLElement>('[data-testid="drawer-toggle"]'))?.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => { if (up) requestMembers(r.session); }, [up, r.session]);
  useLayoutEffect(() => { // a control that went away drops the focus to the body, where Escape no longer reaches the dialog
    const box = root.current;
    if (box === null) return;
    if (r.phase === "done") box.querySelector<HTMLElement>('[data-testid="remove-done"]')?.focus();
    else if (!box.contains(document.activeElement)) box.querySelector<HTMLElement>('[role="dialog"]')?.focus();
  });

  const member = state?.members.find((m) => m.key === r.key);
  const who = member ?? state?.former.find((f) => f.key === r.key);
  const name = who?.name ?? r.key;
  const nameOf = (key: string): string => (key === "lead" ? state?.lead?.name : state?.members.find((m) => m.key === key)?.name) ?? key;
  const lead = state?.lead;
  const leadPane = leadPaneFor(tree, r.session, state);
  const offer = r.facts === undefined ? undefined : offerOf(r.facts);
  const busy = r.phase === "sending";
  const gone = state !== undefined && member === undefined && r.phase !== "done"; // removed meanwhile
  const instance = tree?.instance ?? r.instance;
  const close = () => { closeRemove(); };
  const targets = moveTargets(state, r.key);
  const ready = up && r.check === "ok" && !busy;
  const draft = () => {
    let text = draftOf(r.session, leadPane!).text;
    for (const task of offer!.reassign) text = appendDraft(text, reassignLine(task, name));
    setDraft(r.session, leadPane!, text);
    setDrafted(true);
  };
  const rows = (facts: Facts): [string, string][] => [
    ["Activity", STATUS[facts.status]],
    ["Open work", facts.openAssignments.join(", ") || "None"],
    ["Waiting briefs", facts.queuedBriefs.join(", ") || "None"],
    ...(facts.waitsFor.length > 0 ? [["Waiting for this member", facts.waitsFor.map((w) => `${nameOf(w.worker)}: ${w.text}`).join("; ")] as [string, string]] : []),
    ...(facts.handoffs.length > 0 ? [["Handed to others", facts.handoffs.join(", ")] as [string, string]] : []),
  ];

  return (
    <div class="backdrop r-md-back" ref={root} onKeyDown={(e: KeyboardEvent) => { if (e.key !== "Escape") return; e.stopPropagation(); close(); }}>
      <div class="dialog r-md r-rm" role="dialog" aria-modal="true" aria-labelledby="remove-title" tabIndex={-1} data-testid="remove-dialog">
        <h2 id="remove-title">Remove <bdi>{name}</bdi> from the team?</h2>
        {who !== undefined && (
          <div class="r-rm-who">
            <img src={avatarUrl({ file: who.avatar })} alt="" width={48} height={48} />
            <span><b dir="auto">{who.name}</b><span class="hint" dir="auto">{roleLine(who.name, who.role)}</span></span>
          </div>
        )}
        {gone && <p role="status" data-testid="remove-gone">This member is not in the team any more.</p>}
        {!gone && r.phase !== "done" && (
          <>
            {r.check === "loading" && <p class="hint" role="status" data-testid="remove-loading">Reading the current state…</p>}
            {r.check === "failed" && (
              <div role="alert" data-testid="remove-check-failed">
                <p>Could not read the current state. {r.checkCode !== undefined && CODE_TEXT[r.checkCode]}</p>
                <button type="button" data-testid="remove-recheck" disabled={!up} onClick={() => recheck(instance)}>Try again</button>
              </div>
            )}
            {r.refreshed === true && <p class="r-rm-note" role="status" data-testid="remove-changed">Something changed meanwhile. This is the current state.</p>}
            {r.code !== undefined && <p class="r-md-problem" role="alert" data-testid="remove-refused">Not removed. {refusalText(r.code, name, state)}</p>}
            {r.check === "ok" && r.facts !== undefined && offer !== undefined && (
              <>
                <dl class="r-rm-facts" data-testid="remove-facts">
                  {rows(r.facts).map(([k, v]) => <div key={k}><dt>{k}</dt><dd dir="auto">{v}</dd></div>)}
                </dl>
                {r.facts.status === "unknown" && <p data-testid="remove-unknown">It cannot be told whether <bdi>{name}</bdi> is still running, so removing now is not offered.</p>}
                {offer.free && <p>Nothing is open or waiting. The conversation stays in Team history.</p>}
                {offer.offline && offer.reassign.length > 0 && <p data-testid="remove-offline">The started work stays recorded under <bdi>{name}</bdi>'s name.</p>}
                {offer.reassign.length > 0 && lead !== undefined && leadPane !== undefined && (
                  <div>
                    <button type="button" data-testid="remove-draft" disabled={drafted} onClick={draft}><span>Draft a reassign request to <bdi>{lead.name}</bdi></span></button>
                    {drafted && <p class="hint" role="status" data-testid="remove-drafted">Added to the message box of <bdi>{lead.name}</bdi>. Nothing was sent.</p>}
                  </div>
                )}
                {(r.facts.ownerBriefs ?? 0) > 0 && <p class="r-rm-queue" data-testid="remove-owner-briefs"><a href={roomQueueHref(r.session)} onClick={close}>Reassign or cancel them in the Worker queue first</a></p>}
                {offer.move && (targets.length === 0 ? <p data-testid="remove-no-target">No other member can take the waiting briefs.</p> : (
                  <label class="r-rm-move">
                    <span>Move waiting briefs to</span>
                    <select data-testid="remove-move" value={r.moveTo ?? ""} disabled={busy} onChange={(e) => setMoveTo(e.currentTarget.value || undefined)}>
                      <option value="">Choose a member</option>
                      {targets.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
                    </select>
                  </label>
                ))}
                {offer.whenFree && <p class="hint"><bdi>{name}</bdi> can finish first: no new task can be assigned, and the removal happens once <bdi>{name}</bdi> has been idle for a minute with no open or waiting work.</p>}
              </>
            )}
            {busy && <p role="status" data-testid="remove-busy">Removing <bdi>{name}</bdi>…</p>}
            {r.phase === "lost" && <p role="alert" data-testid="remove-lost">No answer came back, so the result is unknown.</p>}
          </>
        )}
        {r.phase === "done" && (
          <p role="status" data-testid="remove-result">
            {r.sent?.mode === "when_free" ? <><bdi>{name}</bdi> leaves the team when the current work is done. You can take that back with "Cancel removal".</>
              : <><bdi>{name}</bdi> was removed. The conversation is in Team history.{r.sent?.moveTo !== undefined && <> The waiting briefs went to <bdi>{nameOf(r.sent.moveTo)}</bdi>.</>}</>}
          </p>
        )}
        <div class="r-md-foot dialog-actions">
          {r.phase === "done" || gone ? <button type="button" class="primary" data-testid="remove-done" onClick={close}>Done</button> : (
            <>
              <button type="button" data-testid="remove-cancel" disabled={busy} onClick={close}>Cancel</button>
              {offer?.whenFree === true && <button type="button" class="primary" data-testid="remove-when-free" disabled={!ready} onClick={() => sendRemove(instance, "when_free")}>Finish current work first</button>}
              {offer?.now === true && (
                <button type="button" class="danger" data-testid="remove-now" disabled={!ready || (offer.move && r.moveTo === undefined)} onClick={() => sendRemove(instance, "now")}>
                  <span>{offer.move ? "Move briefs and remove" : "Remove"} <bdi>{name}</bdi></span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
