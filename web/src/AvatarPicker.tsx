// [lc94-p10a] Pick one of the robot faces: native radios (arrow keys and the checked state come with them). The caller owns the value.
import { AVATAR_IDS, type AvatarId } from "../../src/shared/members.ts";
import { usedByText, type UsedFace } from "./avatarpicker.ts";
import { avatarUrl } from "./room/personas.ts";
import "./room/room-avatarpicker.css";

export function AvatarPicker({ value, used, onChange }: { value: AvatarId; used: readonly UsedFace[]; onChange(id: AvatarId): void }) {
  return (
    <fieldset class="r-avpick" data-testid="avatar-picker">
      <legend>Avatar</legend>
      <div class="r-avpick-grid">
        {AVATAR_IDS.map((id) => {
          const by = usedByText(used, id);
          return (
            <label class="r-avpick-one" key={id}>
              <input type="radio" class="sr-only" name="member-avatar" value={id} checked={id === value} onChange={() => onChange(id)} />
              <img src={avatarUrl({ file: id })} alt="" width={48} height={48} draggable={false} />
              <span class="sr-only">{id[0]!.toUpperCase() + id.slice(1)}</span>
              {by !== undefined && <span class="r-avpick-by" dir="auto">{by}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
