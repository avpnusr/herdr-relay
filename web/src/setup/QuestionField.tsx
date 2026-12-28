// One question of a step. Nothing is pre-ticked: only a value that was given checks a box. Text is handed on when the field is left or Enter is pressed.
import { useState } from "preact/hooks";
import { SETUP_PATH_MAX, SETUP_PATH_RE } from "../../../src/shared/setup.ts";

export type Question = { id: string; label: string; help?: string } & (
  | { kind: "yesno" | "consent" | "text" | "path" }
  | { kind: "choice"; options: { value: string; label: string }[] }
);

export interface QuestionFieldProps {
  question: Question;
  value?: boolean | string;
  /** Inline, under the field. A path says itself what is wrong with it. */
  error?: string;
  /** undefined = no answer. */
  onChange(value: boolean | string | undefined): void;
}

const badPath = (v: unknown): boolean => typeof v === "string" && v !== "" && (v.length > SETUP_PATH_MAX || !SETUP_PATH_RE.test(v));

export function QuestionField({ question: q, value, error, onChange }: QuestionFieldProps) {
  // what is being typed: a render would otherwise put the old value back into the field. A new value from outside wins.
  const [typed, setTyped] = useState<{ over: unknown; text: string }>();
  const id = `setup-q-${q.id}`;
  const wrong = error ?? (q.kind === "path" && badPath(value) ? "Use an absolute path: letters, digits and . _ + - / only." : undefined);
  const described = [q.help !== undefined ? `${id}-help` : "", wrong !== undefined ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;
  const notes = (
    <>
      {q.help !== undefined && <p class="hint" id={`${id}-help`}>{q.help}</p>}
      {wrong !== undefined && <p class="setup-error" id={`${id}-error`} role="alert">{wrong}</p>}
    </>
  );
  if (q.kind === "consent") {
    return (
      <div class="setup-question">
        <label class="setup-pick">
          <input type="checkbox" checked={value === true} aria-describedby={described} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
          <span>{q.label}</span>
        </label>
        {notes}
      </div>
    );
  }
  if (q.kind === "yesno" || q.kind === "choice") {
    const options: { value: boolean | string; label: string }[] = q.kind === "choice" ? q.options : [{ value: true, label: "Yes" }, { value: false, label: "No" }];
    return (
      <fieldset class="setup-question" aria-describedby={described}>
        <legend>{q.label}</legend>
        {options.map((o) => (
          <label class="setup-pick" key={String(o.value)}>
            <input type="radio" name={id} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
        {notes}
      </fieldset>
    );
  }
  return (
    <div class="setup-question">
      <label for={id}>{q.label}</label>
      <input
        id={id} type="text" value={typed !== undefined && typed.over === value ? typed.text : typeof value === "string" ? value : ""} autocomplete="off" autocapitalize="off" spellcheck={false}
        class={q.kind === "path" ? "mono" : undefined} aria-invalid={wrong !== undefined} aria-describedby={described}
        onInput={(e) => setTyped({ over: value, text: (e.target as HTMLInputElement).value })}
        onChange={(e) => { setTyped(undefined); onChange((e.target as HTMLInputElement).value.trim() || undefined); }}
      />
      {notes}
    </div>
  );
}
