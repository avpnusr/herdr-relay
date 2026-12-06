// What the Notifications row says and offers for each push state (the state machine itself is pushstore.ts).
import type { AlertDelayId } from "../../src/shared/settings.ts";
import type { PushUi } from "./pushstore.ts";

export function pushRowView(ui: PushUi): { text: string; action?: "enable" | "disable"; showTest: boolean } {
  switch (ui) {
    case "needs-install": return { text: "Add herdr to your Home Screen first, then open it from there.", showTest: false };
    case "unsupported": return { text: "This browser cannot receive push notifications.", showTest: false };
    case "unavailable": return { text: "Push is not set up on the server: it needs an https address in allowedOrigins or a pushSubject in its config.", showTest: false };
    case "denied": return { text: "Notifications are blocked for herdr. Allow them in your system or browser settings, then reopen this panel.", showTest: false };
    case "off": return { text: "Off. Turn on to get an alert on this device when the lead agent needs your input or finishes.", action: "enable", showTest: false };
    case "on": return { text: "On. This device gets an alert when the lead agent needs your input or finishes.", action: "disable", showTest: true };
    case "error": return { text: "Something went wrong. Try again.", action: "enable", showTest: false };
  }
}

/** The chip text of one alert delay choice ("0" is the 3 s debounce of the server: right away). */
export const delayLabel = (id: AlertDelayId): string => (id === "0" ? "Right away" : `${id} min`);
