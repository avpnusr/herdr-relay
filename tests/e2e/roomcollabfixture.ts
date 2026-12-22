// The fixture of the Live collaboration panel [lc67 E8]: the locators of the panel, its rows and their words, and a phone context WITH touch.
// The team itself (the lead, the workers, the planted queue log, the state.json) comes from tests/e2e/roomteamfixture.ts - the same fixture the Phase D room e2e uses.
import type { Locator, Page } from "playwright-core";
import { guardStreams, type Harness, type Problems } from "./harness.ts";
import { contexts } from "./roomteamfixture.ts";

/** The panel of the live collaboration (it lives inside "Working now"). */
export const panel = (page: Page): Locator => page.getByTestId("room-collab");
/** The rows of the panel: the actions are `a`/`button` siblings, not rows. */
export const rows = (page: Page): Locator => page.locator('li[data-testid^="room-collab-"]');
export const row = (page: Page, n: number): Locator => page.locator(`li[data-testid="room-collab-${n}"]`);
/** The state words of a row (the chip) and its age: "Assigned · 2 min ago". */
export const chipText = async (r: Locator): Promise<string> => norm(await r.locator(".r-co-st-t").textContent() ?? "");
/** The sentence of a row: "Milo → Kit: Write the report". */
export const sentenceText = async (r: Locator): Promise<string> => (await r.locator(".r-co-text").textContent() ?? "").trim();
/** The non-breaking spaces of the chip become plain ones. */
export const norm = (s: string): string => s.replace(/\u00a0/g, " ").trim();
/** The footer of the panel ("Nothing open right now", "Last 3 of 5 · grouped per assignment", ...). */
export const footerText = async (page: Page): Promise<string> => norm(await panel(page).locator(".r-co-foot").textContent() ?? "");

/** A phone context WITH touch: the tap targets are 44 px only under `pointer: coarse` (base.css:190) and the strip rules need the narrow viewport. */
export async function openTouch(h: Harness, size = { width: 390, height: 844 }): Promise<{ page: Page; problems: Problems }> {
  const context = await h.browser.newContext({ viewport: size, hasTouch: true, storageState: await h.storageState() });
  const problems: Problems = { console: [], pageErrors: [], csp: [] };
  await context.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await guardStreams(context);
  const page = await context.newPage();
  page.on("console", (m) => { if (m.type() === "error" && !(m.location().url.endsWith("/api/me") && m.text().includes("401"))) problems.console.push(m.text()); });
  page.on("pageerror", (e) => problems.pageErrors.push(e.message));
  page.setDefaultTimeout(15_000);
  contexts.push(context);
  return { page, problems };
}
