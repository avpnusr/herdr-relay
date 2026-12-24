// [lc94-p10a] What AvatarPicker.tsx says and what a caller preselects. `used` takes members (and the lead) as they are; leave the edited one out to not count it.
import { AVATAR_IDS, type AvatarId } from "../../src/shared/members.ts";

export interface UsedFace { readonly name: string; readonly avatar: AvatarId }

export function usedByText(used: readonly UsedFace[], id: AvatarId): string | undefined {
  const names = used.filter((u) => u.avatar === id).map((u) => u.name);
  return names.length === 0 ? undefined : `Used by ${names.join(", ")}`;
}
/** The default for a new member: the first face nobody has. With all of them taken, the first one. */
export const firstUnusedAvatar = (used: readonly UsedFace[]): AvatarId => AVATAR_IDS.find((id) => usedByText(used, id) === undefined) ?? AVATAR_IDS[0];
