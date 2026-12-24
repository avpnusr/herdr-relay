// The command menu [lc67 C2-T3]: a modal dialog over the app (search, then jump). DOM focus stays in the input; the active row is named by aria-activedescendant.
// Every label is herdr or agent text, already sanitized by buildItems, and is rendered as a text node. The keys are `commandKey`'s; the toggle (Ctrl/Cmd+K) is the Shell's document listener.
import { useEffect, useRef, useState } from "preact/hooks";
import { rank } from "./commandmatch.ts";
import { buildItems, type CommandItem } from "./commanditems.ts";
import { commandInputOf, type CommandSources } from "./commandinput.ts";
import { commandKey } from "./commandkeys.ts";
import { runCommand, type RunDeps } from "./commandrun.ts";
import { closeCommand } from "./commandstate.ts";
import { LIST_ID, headerAt, moveActive, optionId, resultsText } from "./commandview.ts";
import { queueAnswer } from "./queueview.ts";
import { Icon } from "./room/Icon.tsx";
import { useSignal } from "./useSignal.ts";
import { members } from "./members.ts";

export function CommandPalette({ sources, deps }: { sources: Omit<CommandSources, "queue">; deps: RunDeps }) {
  const queue = useSignal(queueAnswer); // read only: the Shell owns the loop
  useSignal(members); // names [lc94]
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = rank(buildItems(commandInputOf({ ...sources, queue })), query);
  const cur = shown.length === 0 ? -1 : Math.min(active, shown.length - 1);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [cur, query]);

  const run = (it: CommandItem) => {
    closeCommand();
    runCommand(it.run, deps);
  };
  const onKey = (e: KeyboardEvent) => {
    const k = commandKey(e, true);
    if (k === undefined || k === "toggle" || e.isComposing || e.keyCode === 229) return; // the toggle is the Shell's; an IME composition owns its keys
    e.preventDefault();
    e.stopPropagation();
    if (k === "close") closeCommand();
    else if (k === "run") { if (cur >= 0) run(shown[cur]!); }
    else if (k === "trap") input.current?.focus(); // the input is the only stop
    else setActive(moveActive(k, cur, shown.length) ?? 0);
  };

  return (
    <div class="backdrop cmd-root" data-testid="cmd-root" onMouseDown={(e) => { if (e.target === e.currentTarget) closeCommand(); }}>
      <div class="cmd" role="dialog" aria-modal="true" aria-label="Search" data-testid="cmd" onKeyDown={onKey}>
        <div class="cmd-bar">
          <Icon name="search" />
          <input
            ref={input} class="cmd-input" data-testid="cmd-input" type="text" value={query} placeholder="Search or jump to…" aria-label="Search sessions, agents, pages and settings"
            role="combobox" aria-expanded="true" aria-controls={LIST_ID} aria-activedescendant={cur < 0 ? undefined : optionId(cur)} aria-autocomplete="list"
            autocomplete="off" autocapitalize="off" spellcheck={false} maxLength={200} enterkeyhint="go"
            onInput={(e) => { setQuery((e.target as HTMLInputElement).value); setActive(0); }}
          />
          <kbd class="cmd-esc" aria-hidden="true">Esc</kbd>
        </div>
        <ul class="cmd-list" id={LIST_ID} role="listbox" aria-label="Results" data-testid="cmd-list" ref={list}>
          {shown.flatMap((it, i) => [
            headerAt(shown, i) !== undefined && <li key={`h${i}`} class="cmd-group" role="presentation" data-testid="cmd-group">{it.group}</li>,
            <li
              key={i} id={optionId(i)} class={`cmd-row${i === cur ? " is-on" : ""}`} role="option" aria-selected={i === cur} data-testid="cmd-row" data-group={it.group}
              onMouseMove={() => { if (i !== cur) setActive(i); }} onClick={() => run(it)}
            >
              <Icon name={it.icon} />
              <span class="cmd-label" dir="auto">{it.label}</span>
              {it.hint !== undefined && <span class="cmd-hint" dir="auto">{it.hint}</span>}
            </li>,
          ])}
        </ul>
        {shown.length === 0 && <p class="cmd-empty" data-testid="cmd-empty">Nothing matches. Agents and ideas are searched in the selected session only.</p>}
        <div class="sr-only" role="status" data-testid="cmd-live">{resultsText(shown.length)}</div>
      </div>
    </div>
  );
}
