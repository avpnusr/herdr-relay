// The fixture of the animated-avatar e2e [lc69 T5]: ONE session with THREE agent panes, ready for the Team Room.
// It is a MODULE (not a part of the test file) so that the screenshot script of T6 can drive the very same room.
//
// The panes (all from the shared pi fixture, tests/e2e/pifixture.ts: a fake `pi` in the foreground, a planted pi session file, the agent named):
// - the lead: the pane WITHOUT a name is the lead (the rule of isLeadPane) -> the persona Milo, the odd 640x512 art;
// - the worker `backend` -> Kit, a crew person with the focus eyes (he is the one with the lamp);
// - the worker `frontend` -> Ada, who stays idle: the idle look.
// The panes are cycled working -> blocked -> done; every step waits for the CLASS of the avatar root (no sleeps).
// Nothing of the real home is touched: the quota guard reads a temp path.
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { startHarness, waitUntil, type Harness, type Throwaway } from "./harness.ts";
import { createPiFixture, type PiFixture, type PiPane } from "./pifixture.ts";

export interface AvatarFixture {
  /** the app (the harness): its URL, its browser and its home */
  h: Harness;
  /** the pi fixture (the fake pi and the reports) */
  fx: PiFixture;
  /** the throwaway session with the three agent panes */
  s: Throwaway;
  /** the lead (Milo) */
  milo: PiPane;
  /** the worker `backend` (Kit) */
  kit: PiPane;
  /** the worker `frontend` (Ada, idle) */
  ada: PiPane;
  /** the pi session file of the lead pane (a state report must carry it) */
  miloFile: string;
  /** the pi session file of the backend pane */
  kitFile: string;
  /** the URL of the room of the session */
  roomUrl: () => string;
  /** opens the room and waits for the roster */
  gotoRoom: (page: Page) => Promise<void>;
  /** the layered root of the card of a pane (the span with the layers inside) */
  rootOf: (page: Page, pane: string) => ReturnType<Page["locator"]>;
  /** the classes of that root */
  classOf: (page: Page, pane: string) => Promise<string>;
  /** waits until the root carries the class */
  waitLook: (page: Page, pane: string, cls: string, timeout?: number) => Promise<void>;
  /** reports the state of the pane and waits until the card carries the class of that state */
  drive: (page: Page, pane: string, file: string, state: "working" | "blocked" | "done") => Promise<void>;
  /** stops the app */
  stop: () => Promise<void>;
}

export async function startAvatarFixture(): Promise<AvatarFixture> {
  const h = await startHarness({ config: { claudeUsageFile: join(tmpdir(), `herdr-webui-e2e-avataranim-${process.pid}.json`) } });
  const fx = createPiFixture(h);
  const s = await h.newSession();
  const miloFile = fx.sessionFile("lc69-lead.jsonl", "");
  const milo = await fx.plantedPane("lc69-lead", "working", miloFile, s);
  const kitFile = fx.sessionFile("lc69-backend.jsonl", "");
  const kit = await fx.namedPlantedPane("backend", "idle", kitFile, s, { fresh: true });
  const ada = await fx.namedPlantedPane("frontend", "idle", fx.sessionFile("lc69-frontend.jsonl", ""), s, { fresh: true });

  const roomUrl = (): string => `${h.url}/#/s/${encodeURIComponent(s.name)}/room`;
  const gotoRoom = async (page: Page): Promise<void> => {
    await page.goto(roomUrl());
    await page.getByTestId("room-roster-slot").waitFor({ state: "visible", timeout: 30_000 });
  };
  const rootOf = (page: Page, pane: string) => page.getByTestId(`room-card-${pane}`).locator(".r-avl").first();
  const classOf = async (page: Page, pane: string): Promise<string> => (await rootOf(page, pane).getAttribute("class")) ?? "";
  const lookIs = async (page: Page, pane: string, cls: string): Promise<boolean> => (await classOf(page, pane)).includes(cls);
  const waitLook = async (page: Page, pane: string, cls: string, timeout = 20_000): Promise<void> => {
    await rootOf(page, pane).waitFor({ state: "attached", timeout });
    await waitUntil(`the card of ${pane} to carry ${cls}`, async () => lookIs(page, pane, cls), timeout);
  };
  const drive = async (page: Page, pane: string, file: string, state: "working" | "blocked" | "done"): Promise<void> => {
    if (state !== "done") {
      fx.markWithSession(s, pane, state, file);
      await waitLook(page, pane, `is-${state}`);
      return;
    }
    // "done" is herdr's own word for a finished agent: a working -> idle cycle (herdr swallows the first one now and then)
    for (let attempt = 0; attempt < 6; attempt++) {
      fx.markWithSession(s, pane, "working", file);
      await waitLook(page, pane, "is-working");
      fx.markWithSession(s, pane, "idle", file);
      await waitLook(page, pane, "is-done", 8_000).catch(() => {});
      if (await lookIs(page, pane, "is-done")) return;
    }
    throw new Error(`the pane ${pane} never showed the done state`);
  };
  return { h, fx, s, milo, kit, ada, miloFile, kitFile, roomUrl, gotoRoom, rootOf, classOf, waitLook, drive, stop: async () => { await h.stop(); } };
}
