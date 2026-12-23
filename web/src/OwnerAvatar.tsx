// The owner's picture [lc90 t7]: always decorative (a name or a label stands beside it). A custom picture is a JPEG, so it is shown round; the default art keeps its own shape.
import { useState } from "preact/hooks";
import { bgImageUrl } from "../../src/shared/background.ts";
import { OWNER_ART, owner } from "./owner.ts";
import { useSignal } from "./useSignal.ts";

export function OwnerAvatar({ size }: { size: 20 | 24 | 28 | 40 | 96 }) {
  const url = bgImageUrl(useSignal(owner).avatar);
  const [failed, setFailed] = useState<string>();
  const custom = url !== undefined && url !== failed;
  return <img class={`owner-av is-${size}${custom ? " is-custom" : ""}`} src={custom ? url : OWNER_ART} alt="" width={size} height={size} draggable={false} onError={custom ? () => setFailed(url) : undefined} />;
}
