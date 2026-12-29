// The icon of a session [lc126]: the owner's picture, else two letters on one of six colours. Always decorative: the session name stands beside it.
import { useState } from "preact/hooks";
import { bgImageUrl } from "../../src/shared/background.ts";
import { iconColour, iconLetters, iconUploads, sessionIcons } from "./sessionicons.ts";
import { useSignal } from "./useSignal.ts";

export function SessionIcon({ name, size }: { name: string; size: "brand" | "row" }) {
  const icons = useSignal(sessionIcons);
  const url = bgImageUrl(Object.hasOwn(icons, name) ? icons[name] : undefined);
  const tried = `${useSignal(iconUploads)} ${url}`;
  const [failed, setFailed] = useState<string>(); // a picture that is gone shows the letters, until the next upload
  return url !== undefined && tried !== failed
    ? <img class={`session-icon is-${size}`} data-testid="session-icon" data-kind="picture" src={url} alt="" draggable={false} onError={() => setFailed(tried)} />
    : <span class={`session-icon is-${size}`} data-testid="session-icon" data-kind="auto" data-colour={iconColour(name)} aria-hidden="true">{iconLetters(name)}</span>;
}
