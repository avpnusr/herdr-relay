// The fixture of the ask e2e [lc67 p5 T9]: the team, the planted ask log and the shared locators.
// The lead is IDLE (an ask is cleared when the lead works) and the session has a lane (the feed carries the lead pane: without one the queue answer has no asks).
// Nothing of the real home is touched: the queue log lives under the harness home.
import type { Page } from "playwright-core";
import { waitUntil, type Harness } from "./harness.ts";
import type { PiFixture } from "./pifixture.ts";
import { laneFile, team, writeState, type Team } from "./roomteamfixture.ts";

export type { Team };

/** The team of the ask tests: an idle lead and a lane (the feed's lead pane). */
export async function askTeam(h: Harness, fx: PiFixture, o: { leadName?: string } = {}): Promise<Team> {
  const t = await team(h, fx, { leadState: "idle", ...(o.leadName !== undefined ? { leadName: o.leadName } : {}), workerFile: (s) => laneFile(s, "backend", "claude-sonnet-5-5") });
  writeState(t);
  return t;
}

/** The visible text of a pane: the fake herdr records what was typed into it. */
export const paneScreen = (t: Team, pane: string): string => t.s.herdr("pane", "read", pane, "--source", "visible", "--lines", "20");

/** The hero of the room (it is the ask's home). */
export const hero = (page: Page) => page.getByTestId("room-hero");
/** The option buttons of the hero (one per option of the ask). */
export const options = (page: Page) => page.getByTestId("room-hero-ask-option");
/** The hero's pager ("1 of 2"). */
export const pager = (page: Page) => page.getByTestId("room-hero-pager");

/** Waits until the hero shows the question. */
export const waitAsk = async (page: Page, text: string): Promise<void> => {
  await waitUntil(`the hero to show the ask "${text}"`, async () => (await hero(page).count()) > 0 && (await hero(page).innerText()).includes(text), 40_000);
};

/** Waits until the hero is gone (no item needs the owner any more). */
export const waitNoAsk = async (page: Page): Promise<void> => {
  await waitUntil("the hero to be gone", async () => (await hero(page).count()) === 0, 40_000);
};
