// [lc130-u3d] The API key field of one provider row. The key lives in the field only: read at the confirm click, cleared, sent once (lc130-a3 S1).
import { useEffect, useRef, useState } from "preact/hooks";
import type { ProviderKeyExisting } from "../../../src/shared/providers.ts";
import type { SetupProviderRow } from "../../../src/shared/setup.ts";
import { askKeyEntry, KEY_WORDS, sendKey } from "./keylogic.ts";
import { destinationText } from "./providerlogic.ts";

type Step =
  | { at: "closed"; note?: string }
  | { at: "asking" }
  | { at: "off"; text: string }
  | { at: "form" | "confirm"; existing?: ProviderKeyExisting | undefined; text?: string }
  | { at: "sending" };

const SAVED = { key: "key", subscription: "subscription login" } as const;

export function KeyEntry({ row, onSaved }: { row: SetupProviderRow; onSaved(): void }) {
  const [step, setStep] = useState<Step>({ at: "closed" });
  const input = useRef<HTMLInputElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const used = useRef(false);
  const turn = useRef(0);
  // [lc130-u3g] no /login for `moved`: it would give the key to that same address. [lc130-u3h] Nor for a models.json Relay does not trust.
  const login = (text: string) => text === KEY_WORDS.models_json ? null
    : text !== KEY_WORDS.moved ? <> Instead, type <code>/login {row.id}</code> in pi.</>
    : row.kind === "endpoint" ? " Correct that entry in models.json. If it is missing, use Change or repair on this connection in Settings."
      : " Correct or remove that entry in models.json first.";
  const clear = () => { if (input.current) input.current.value = ""; };

  useEffect(() => clear, []); // leaving with a pasted key
  useEffect(() => {
    if (step.at === "form") input.current?.focus();
    else if (step.at === "confirm") yes.current?.focus();
    else if (used.current && (step.at === "off" || step.at === "closed")) start.current?.focus();
  }, [step.at]);

  const open = async () => {
    used.current = true;
    const mine = ++turn.current;
    setStep({ at: "asking" });
    const answer = await askKeyEntry(row.id);
    if (turn.current === mine) setStep(answer.available ? { at: "form" } : { at: "off", text: answer.text });
  };
  const cancel = () => { turn.current++; clear(); setStep({ at: "closed" }); };
  const save = async (existing: ProviderKeyExisting | undefined) => {
    const key = input.current?.value.trim() ?? "";
    clear();
    if (key === "") return setStep({ at: "form", existing });
    setStep({ at: "sending" });
    const answer = await sendKey(row.id, key, existing);
    if (answer.ok) { setStep({ at: "closed", note: "Key saved. Use Test reply to check that it works." }); onSaved(); }
    else if (answer.changed === true) setStep({ at: "form", existing: answer.existing, text: answer.text });
    else if (answer.existing !== undefined) setStep({ at: "form", existing: answer.existing });
    else {
      setStep(answer.again ? { at: "form", existing, text: answer.text } : { at: "off", text: answer.text });
      if (answer.maybe === true) onSaved(); // [lc130-u3g] "check with Test reply": the row must show what there is now
    }
  };

  return (
    <div class="setup-question">
      {(step.at === "closed" || step.at === "off") && (
        <>
          {step.at === "off" && <p class="setup-error" role="alert">{step.text}{login(step.text)}</p>}
          {step.at === "closed" && step.note !== undefined && <p class="setup-said" role="status">{step.note}</p>}
          <div class="setup-actions"><button type="button" ref={start} onClick={open} aria-label={`Enter API key: ${row.name}`}>Enter API key</button></div>
        </>
      )}
      {(step.at === "asking" || step.at === "sending") && <p class="setup-said" role="status">{step.at === "asking" ? "Checking…" : "Saving…"}</p>}
      {(step.at === "form" || step.at === "confirm") && (
        <form class="setup-question" onSubmit={(e) => {
          e.preventDefault();
          if (step.at !== "form") return;
          const empty = (input.current?.value.trim() ?? "") === "";
          setStep(empty ? { ...step, text: "Paste the key first." } : { at: "confirm", existing: step.existing });
        }}>
          {step.existing !== undefined && <p>A {SAVED[step.existing]} is already saved for {row.name}. To replace it, paste the new key again.</p>}
          {step.text !== undefined && <p class="setup-error" role="alert">{step.text}{login(step.text)}</p>}
          <label class="setup-question">
            <span>API key for {row.name}</span>
            {/* no name: a form submit can never put it into a URL */}
            <input type="password" ref={input} autocomplete="off" autocapitalize="off" spellcheck={false} />
          </label>
          {step.at === "form" ? (
            <div class="setup-actions">
              <button type="submit">Save key</button>
              <button type="button" onClick={cancel}>Cancel</button>
            </div>
          ) : (
            <div class="setup-confirm" role="group" aria-label={`Save the key for ${row.name}`}>
              <p>{step.existing === undefined ? `Save this key for ${row.name}?` : `Replace the saved ${SAVED[step.existing]} for ${row.name}? It cannot be brought back.`}</p>
              <p>pi keeps it as plain text in its auth.json on the Relay computer, where your user and agents running as you can read it. {destinationText(row)} It does not go into containers.</p>
              <div class="setup-actions">
                <button type="button" class="primary" ref={yes} onClick={() => save(step.existing)}>{step.existing === undefined ? "Yes, save it" : "Yes, replace it"}</button>
                <button type="button" onClick={cancel}>Cancel</button>
              </div>
            </div>
          )}
        </form>
      )}
    </div>
  );
}
