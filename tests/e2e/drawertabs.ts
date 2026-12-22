// The tabs of the agent drawer [lc74]: the Overview holds the task title, the message lines of the lead and the Technical details (with the link to the live terminal).
// The drawer of the design opens on the Conversation; everything that the old drawer showed in one panel now lives in the Overview (the design, part 3).
import type { Page } from "playwright-core";
import { waitUntil } from "./harness.ts";

export type DrawerTab = "conversation" | "overview" | "activity";

/** A tab of the drawer, selected (the tab is a button with aria-selected). */
export async function openTab(page: Page, tab: DrawerTab): Promise<void> {
  const el = page.getByTestId(`room-drawer-tab-${tab}`);
  await el.waitFor({ state: "visible", timeout: 20_000 });
  if ((await el.getAttribute("aria-selected")) !== "true") await el.click();
  await waitUntil(`the ${tab} tab of the drawer`, async () => (await el.getAttribute("aria-selected")) === "true", 10_000);
}

/** The Overview tab of the drawer: the task title, the lead's message lines and the Technical details live there. */
export const openOverview = (page: Page): Promise<void> => openTab(page, "overview");

/** The Technical details of the Overview (a <details>): the link to the live terminal lives inside it. */
export async function openTechnicalDetails(page: Page): Promise<void> {
  const details = page.locator("details.r-dd").first();
  await details.waitFor({ state: "visible", timeout: 20_000 });
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) await details.locator("summary").first().click();
  await page.getByTestId("room-drawer-terminal").waitFor({ state: "visible", timeout: 20_000 });
}
