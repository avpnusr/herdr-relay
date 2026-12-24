// [lc94-p11a, shared since p11b] The fields of a team member or of a template: face, name, role, avatar, description, model, role instructions. The caller owns the values.
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { ROLE_TEXT_MAX } from "../../src/shared/members.ts";
import type { ModelList } from "../../src/shared/models.ts";
import { AvatarPicker } from "./AvatarPicker.tsx";
import type { UsedFace } from "./avatarpicker.ts";
import type { AddFields, Problems } from "./memberadd.ts";
import { ModelButton } from "./ModelPicker.tsx";
import { avatarUrl } from "./room/personas.ts";

const HELPER = "Describe this team member's responsibilities, expertise and how they should collaborate with the team.";
/** A short outline as a placeholder, never as text. */
const OUTLINE = "Expertise: …\nResponsibilities: …\nScope: …\nWhat to report to the lead, and when to ask: …";

export interface WorkerFieldsProps {
  prefix: "member" | "template";
  fields: Readonly<AddFields>;
  model: string | undefined;
  list: ModelList | undefined;
  used: readonly UsedFace[];
  disabled: boolean;
  /** The problem to show at a field, if any. */
  shown(key: keyof Problems): string | undefined;
  onEdit(patch: Partial<AddFields>): void;
  onPickModel(): void;
  /** Fields that cannot be changed for this member (the lead, one the team script does not manage) [lc94-p10b]. */
  hide?: readonly ("role" | "description" | "model" | "text")[];
  /** The instructions are not here (yet): nothing to type over. */
  textOff?: boolean;
  nameExtra?: ComponentChildren;
  /** Next to the "Role instructions" label. */
  textTag?: ComponentChildren;
  /** Under the instructions. */
  textExtra?: ComponentChildren;
}

export function WorkerFields({ prefix, fields: f, model, list, used, disabled, shown, onEdit, onPickModel, nameExtra, textTag, textExtra, hide = [], textOff = false }: WorkerFieldsProps) {
  const [expanded, setExpanded] = useState(false);
  const field = (key: "name" | "role" | "description" | "text", hint?: string) => ({
    "aria-invalid": shown(key) !== undefined,
    "aria-describedby": [hint, shown(key) !== undefined ? `${prefix}-${key}-problem` : undefined].filter(Boolean).join(" ") || undefined,
  });
  const problem = (key: keyof Problems) => shown(key) !== undefined && <p class="r-md-problem" id={`${prefix}-${key}-problem`}>{shown(key)}</p>;
  const set = (key: keyof AddFields) => (e: Event) => onEdit({ [key]: (e.target as HTMLInputElement).value });
  return (
    <>
      <div class="r-md-who">
        <img class="r-md-face" src={avatarUrl({ file: f.avatar })} alt="" width={112} height={112} />
        <div class="r-md-ids">
          <label for={`${prefix}-name`}>Name</label>
          <input id={`${prefix}-name`} type="text" autocomplete="off" maxLength={40} value={f.name} onInput={set("name")} {...field("name")} />
          {problem("name")}
          {nameExtra}
          {!hide.includes("role") && (
            <>
              <label for={`${prefix}-role`}>Role</label>
              <input id={`${prefix}-role`} type="text" autocomplete="off" maxLength={40} placeholder="Frontend developer" value={f.role} onInput={set("role")} {...field("role")} />
              {problem("role")}
            </>
          )}
        </div>
      </div>
      <AvatarPicker value={f.avatar} used={used} onChange={(avatar) => onEdit({ avatar })} />
      {!hide.includes("description") && (
        <>
          <label for={`${prefix}-description`}>Description (optional)</label>
          <input id={`${prefix}-description`} type="text" autocomplete="off" maxLength={200} value={f.description} onInput={set("description")} {...field("description")} />
          {problem("description")}
        </>
      )}
      {!hide.includes("model") && (
        <>
          <span class="mp-field-label" aria-hidden="true">Model</span>
          <ModelButton testid={`${prefix}-model`} label={prefix === "member" ? "the new member" : "the template"} value={model} isDefault={f.model === undefined && model !== undefined} list={list} disabled={disabled} describedBy={shown("model") !== undefined ? `${prefix}-model-problem` : undefined} onClick={onPickModel} />
          {problem("model")}
        </>
      )}
      {!hide.includes("text") && (
        <>
          <div class="r-md-under">
            <label for={`${prefix}-text`}>Role instructions</label>
            {textTag}
          </div>
          <p class="hint" id={`${prefix}-text-help`}>{HELPER}</p>
          <textarea id={`${prefix}-text`} class="r-md-text" data-big={expanded ? "" : undefined} rows={6} placeholder={OUTLINE} value={f.text} disabled={textOff} onInput={set("text")} {...field("text", `${prefix}-text-help`)} />
          <div class="r-md-under">
            <span class="hint" data-testid={`${prefix}-count`}>{f.text.length.toLocaleString("en-US")} / {ROLE_TEXT_MAX.toLocaleString("en-US")}</span>
            <button type="button" data-testid={`${prefix}-expand`} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>Expand</button>
          </div>
          {textExtra}
          {problem("text")}
        </>
      )}
    </>
  );
}
