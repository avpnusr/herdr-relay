// The checks of a step: each one in words (four states, never collapsed) with its way out: a fix that asks before it runs, a command to copy, or a link.
import { useEffect, useRef, useState } from "preact/hooks";
import { SETUP_INSTALLABLES, type SetupCheckItem, type SetupCheckState, type SetupClientMsg, type SetupFixId, type SetupInstallableId, type SetupStep } from "../../../src/shared/setup.ts";
import { useConfirmFocus } from "./confirmfocus.ts";
import { startRecheck } from "./recheck.ts";

const STATE: Record<SetupCheckState, { text: string; mark: string }> = {
  ok: { text: "OK", mark: "✓" },
  attention: { text: "Needs attention", mark: "!" },
  optional: { text: "Optional", mark: "+" },
  not_checked: { text: "Not checked", mark: "–" },
  unknown: { text: "Could not check", mark: "?" },
};
const INSTALLS: Partial<Record<SetupFixId, SetupInstallableId>> = { "install-pi": "pi", "install-pi-intercom": "pi-intercom", "install-pi-claude-bridge": "pi-claude-bridge", "install-pi-ollama-cloud": "pi-ollama-cloud" };
const FIXES: Record<Exclude<SetupFixId, "install-pi" | "install-pi-intercom" | "install-pi-claude-bridge" | "install-pi-ollama-cloud">, { label: string; ask: string }> = {
  "herdr-integration-pi": { label: "Add herdr's pi integration", ask: "Install herdr's pi integration (herdr integration install pi)?" },
  "restore-config": { label: "Restore the previous configuration", ask: "Put the previous configuration back and restart the service?" },
  "test-session": { label: "Start a test session", ask: "Start a session with pi in your working folder, without a model call, and delete it again?" },
};

type Fix = Extract<NonNullable<SetupCheckItem["fix"]>, { kind: "fix" | "permissions" }>;

/** The button, the question before it, and the message that runs it. */
function fixOf(fix: Fix): { label: string; ask: string[]; msg: SetupClientMsg } {
  if (fix.kind === "permissions") return { label: "Fix permissions", ask: ["Remove write permission for group and others from this folder (not from what is in it)?"], msg: { t: "setup.fix", id: "permissions", index: fix.index, confirm: true } };
  const msg: SetupClientMsg = { t: "setup.fix", id: fix.id, confirm: true };
  const own = fix.confirm !== undefined ? [fix.confirm] : [];
  const id = INSTALLS[fix.id];
  if (id === undefined) {
    const f = FIXES[fix.id as keyof typeof FIXES];
    return { label: f.label, ask: own.length > 0 ? own : [f.ask], msg };
  }
  const p = SETUP_INSTALLABLES[id];
  return {
    label: `Install ${p.name}`,
    ask: [
      ...own,
      `Install ${p.name} ${p.version} from ${p.source} (${p.registry})? Its own dependencies are chosen by npm now. It is downloaded and runs as your user.`,
      ...(id === "pi" ? ["pi is the agent needed to fully work with Herdr Relay."] : []),
    ],
    msg,
  };
}

export function CopyButton({ text }: { text: string }) {
  const [said, setSaid] = useState("");
  const copy = () => {
    void (async () => {
      try { await navigator.clipboard.writeText(text); setSaid("Copied"); } catch { setSaid("Copy failed: select the text and copy it"); }
    })();
  };
  return (
    <>
      <button type="button" onClick={copy}>Copy</button>
      <span class="setup-said" role="status">{said}</span>
    </>
  );
}

export interface CheckRowProps {
  item: SetupCheckItem;
  busy?: boolean;
  onFix(m: SetupClientMsg): void;
  /** Present where "Change this" jumps to the step of the check. */
  onStep?(step: SetupStep): void;
}

export function CheckRow({ item, busy, onFix, onStep }: CheckRowProps) {
  const [asking, setAsking] = useState(false);
  const { yes, start, row, closing } = useConfirmFocus(asking);
  const { fix } = item;
  const run = fix?.kind === "fix" || fix?.kind === "permissions" ? fixOf(fix) : undefined;
  return (
    <li class="setup-check" data-state={item.state} ref={row} tabIndex={-1}>
      <p class="setup-check-state"><span aria-hidden="true">{STATE[item.state].mark}</span> {STATE[item.state].text}</p>
      <p class="setup-check-text">{item.text}</p>
      {fix?.kind === "command" && <div class="setup-actions"><code class="setup-command">{fix.text}</code><CopyButton text={fix.text} /></div>}
      {fix?.kind === "link" && <div class="setup-actions"><a class="setup-link" href={fix.href} target="_blank" rel="noopener noreferrer">{fix.label}</a></div>}
      {run !== undefined && !asking && <div class="setup-actions"><button type="button" ref={start} disabled={busy} onClick={() => setAsking(true)}>{run.label}</button></div>}
      {run !== undefined && asking && (
        <div class="setup-confirm" role="group" aria-label={run.label}>
          {run.ask.map((line) => <p key={line}>{line}</p>)}
          <div class="setup-actions">
            <button type="button" class="primary" ref={yes} disabled={busy} onClick={() => { closing("row"); setAsking(false); onFix(run.msg); }}>Yes, continue</button>
            <button type="button" onClick={() => { closing("start"); setAsking(false); }}>Cancel</button>
          </div>
        </div>
      )}
      {onStep !== undefined && item.step !== undefined && item.state !== "ok" && <div class="setup-actions"><button type="button" onClick={() => onStep(item.step!)}>Change this</button></div>}
    </li>
  );
}

export interface CheckListProps extends Omit<CheckRowProps, "item"> {
  items: SetupCheckItem[];
  onRecheck(): void;
  /** Said when the list is not current. */
  note?: string | undefined;
}

export function CheckList({ items, busy, note, onFix, onRecheck, onStep }: CheckListProps) {
  // something to do outside the page: look again without being asked
  const open = items.some((i) => i.state !== "ok" && (i.fix?.kind === "command" || i.fix?.kind === "link"));
  const latest = useRef(onRecheck);
  latest.current = onRecheck;
  useEffect(() => (open && !busy ? startRecheck(() => latest.current()) : undefined), [open, busy]); // a run goes on: one engine run at a time
  return (
    <>
      {note !== undefined && <p class="setup-said" role="status">{note}</p>}
      <ul class="setup-checks">
        {items.map((item) => <CheckRow key={item.id} item={item} busy={busy} onFix={onFix} onStep={onStep} />)}
      </ul>
      <div class="setup-actions"><button type="button" disabled={busy} onClick={onRecheck}>Check again</button></div>
    </>
  );
}
