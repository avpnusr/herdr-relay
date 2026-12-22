// E2E of the animated avatars [lc69 T5]: the layered, animated avatars of the Team Room.
// Plan: docs/superpowers/plans/2026-12-21-animated-avatars.md, task T5 (the cases a-f).
//
// THE FIXTURE lives in tests/e2e/avataranimfixture.ts (a module, so the screenshot script of T6 drives the very same room): ONE session with THREE agent
// panes - the lead (the pane WITHOUT a name is the lead: the persona Milo, the odd 640x512 art), the worker `backend` (Kit, a crew person with the
// focus eyes) and the worker `frontend` (Ada, who stays idle: the idle look). The panes are cycled working -> blocked -> done and every step waits for
// the CLASS of the avatar root (no sleeps, no fixtures of the DOM). Nothing of the real home is touched: the quota guard reads a temp path.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { BrowserContext, Page } from "playwright-core";
import { cspViolations, openPage, waitUntil, type E2EPage } from "./harness.ts";
import { startAvatarFixture, type AvatarFixture } from "./avataranimfixture.ts";

let f: AvatarFixture;
before(async () => { f = await startAvatarFixture(); });
after(async () => { await f?.stop(); });
const contexts: BrowserContext[] = [];
afterEach(async () => { while (contexts.length) await contexts.pop()!.close().catch(() => {}); });

// ---- the page -----------------------------------------------------------------------------------------------------------------------

interface Watch { page: Page; responses: { url: string; status: number }[]; failed: string[]; problems: E2EPage["problems"] }

/** A page with the network watched: every answer and every failed request. */
const open = async (size = { width: 1440, height: 900 }): Promise<Watch> => {
  const p = await openPage(f.h, true, size);
  const responses: { url: string; status: number }[] = [];
  const failed: string[] = [];
  p.page.on("response", (r) => responses.push({ url: r.url(), status: r.status() }));
  p.page.on("requestfailed", (r) => failed.push(`${r.url()}: ${r.failure()?.errorText ?? "?"}`));
  contexts.push(p.context);
  return { page: p.page, responses, failed, problems: p.problems };
};

// ---- a: the card carries the layered avatar -----------------------------------------------------------------------------------------

test("avataranim (a): the card carries the layered avatar: the root, its name, the look and the layers of it", async () => {
  const { page } = await open();
  await f.gotoRoom(page);
  const root = f.rootOf(page, f.milo.pane);
  await root.waitFor({ state: "attached", timeout: 20_000 });
  assert.equal(await root.evaluate((el) => el.tagName.toLowerCase()), "span", "the layered root is a span");
  assert.equal(await root.getAttribute("role"), "img", "the root carries the image role");
  assert.equal(await root.getAttribute("aria-label"), "Milo, lead", "the name is the label and the role");
  const cls = await f.classOf(page, f.milo.pane);
  for (const c of ["is-working", "l-working", "t-live"]) assert.ok(cls.includes(c), `the root carries ${c} (${cls})`);
  assert.equal(await page.getByTestId(`room-card-${f.milo.pane}`).locator("img.r-av").count(), 0, "the card has no still avatar");
  // Milo's working look: his antenna ball and his three dots (he has no lamp)
  assert.equal(await root.locator(".r-avl-ant").count(), 1, "Milo has the antenna ball");
  assert.equal(await root.locator(".r-avl-d").count(), 3, "Milo has his three dots");
  assert.equal(await root.locator(".r-avl-ind").count(), 0, "Milo has no lamp layer");
  assert.notEqual(await root.locator(".r-avl-rig").evaluate((el) => getComputedStyle(el).animationName), "none", "the rig animates while working");
  // Ada stays idle: her idle face breathes
  const idle = f.rootOf(page, f.ada.pane);
  await idle.waitFor({ state: "attached", timeout: 20_000 });
  const icl = await f.classOf(page, f.ada.pane);
  for (const c of ["is-idle", "l-idle", "t-live"]) assert.ok(icl.includes(c), `Ada's root carries ${c} (${icl})`);
  assert.equal(await idle.getAttribute("aria-label"), "Ada, frontend", "Ada's name is the label and the role");
  assert.equal(await idle.locator(".r-avl-orig").count(), 1, "Ada has the original face");
  assert.equal(await idle.locator(".r-avl-blink").count(), 1, "Ada has the blinking face");
  // [lc76] calm roster: a roster tile does not breathe, it only blinks
  assert.equal(await idle.locator(".r-avl-rig").evaluate((el) => getComputedStyle(el).animationName), "none", "the idle rig stands still in the roster");
  assert.notEqual(await idle.locator(".r-avl-blink").evaluate((el) => getComputedStyle(el).animationName), "none", "the idle face blinks");
});

// ---- b: the lamp of the crew person is masked and fetched ---------------------------------------------------------------------------

test("avataranim (b): the lamp of the crew person is masked: the mask is there and the file answers 200", async () => {
  const { page, responses } = await open();
  await f.gotoRoom(page);
  await f.drive(page, f.kit.pane, f.kitFile, "working");
  const card = page.getByTestId(`room-card-${f.kit.pane}`);
  await card.scrollIntoViewIfNeeded();
  const lamp = card.locator(".r-avl-ind");
  await lamp.waitFor({ state: "attached", timeout: 20_000 });
  const mask = await lamp.evaluate((el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage);
  assert.ok(mask !== "none" && mask.includes("indicator"), `the lamp is masked (${mask})`);
  await waitUntil("the indicator file to be fetched", () => responses.some((r) => r.url.endsWith("/avatars/kit/indicator.webp")), 20_000);
  const file = responses.find((r) => r.url.endsWith("/avatars/kit/indicator.webp"))!;
  assert.equal(file.status, 200, "the indicator file answers 200");
  // the working lamp is the blue light of the token (read through a probe, never a literal)
  const blue = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--av-lt-work)";
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  });
  assert.equal(await lamp.evaluate((el) => getComputedStyle(el).backgroundColor), blue, "the working lamp is the blue light");
});

// ---- c: the network ----------------------------------------------------------------------------------------------------------------

test("avataranim (c): only the people on screen are fetched, every file answers 200 and nothing fails", async () => {
  const { page, responses, failed } = await open();
  await f.gotoRoom(page);
  await f.drive(page, f.kit.pane, f.kitFile, "working");
  await waitUntil("the layers of the lead to be fetched", () => responses.some((r) => r.url.includes("/avatars/milo/")), 20_000);
  const files = responses.filter((r) => r.url.includes("/avatars/"));
  assert.ok(files.length > 0, "the layer files were fetched");
  for (const f2 of files) assert.equal(f2.status, 200, `${f2.url} answers 200`);
  assert.deepEqual(failed, [], "no request failed");
  // no other origin
  for (const f2 of responses) assert.equal(new URL(f2.url).origin, new URL(f.h.url).origin, `${f2.url} is from the app's own host`);
  // the folders that were fetched are the people on screen (no preload of the other 13)
  const onScreen = await page.locator("[data-testid^='room-card-'][data-av]").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.av ?? ""));
  const folders = new Set(files.map((f2) => new URL(f2.url).pathname.split("/")[2] ?? "").filter((x) => x.endsWith(".webp") === false));
  for (const folder of folders) assert.ok(onScreen.includes(folder), `the folder ${folder} is a person on screen (${onScreen.join(", ")})`);
  assert.deepEqual(await cspViolations(page), [], "no CSP violation");
});

// ---- d: the reduced motion ---------------------------------------------------------------------------------------------------------

test("avataranim (d): with the reduced motion nothing animates: the dots and the tilt stay", async () => {
  const { page } = await open();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await f.gotoRoom(page);
  await f.drive(page, f.kit.pane, f.kitFile, "working");
  const counts = await page.locator(".r-avl").evaluateAll((els) => els.map((el) => el.getAnimations({ subtree: true }).length));
  assert.ok(counts.length > 0, "the page has layered avatars");
  assert.deepEqual(counts.filter((n) => n !== 0), [], `no animation runs (${counts.join(",")})`);
  const dot = page.getByTestId(`room-card-${f.kit.pane}`).locator(".r-avl-dot").first();
  assert.equal(await dot.evaluate((el) => getComputedStyle(el).opacity), "1", "the dots stay visible");
  await f.drive(page, f.kit.pane, f.kitFile, "blocked");
  const rig = page.getByTestId(`room-card-${f.kit.pane}`).locator(".r-avl-rig");
  const transform = await rig.evaluate((el) => getComputedStyle(el).transform);
  assert.ok(transform !== "none" && transform.startsWith("matrix"), `the waiting rig is tilted (${transform})`);
  const after = await page.locator(".r-avl").evaluateAll((els) => els.map((el) => el.getAnimations({ subtree: true }).length));
  assert.deepEqual(after.filter((n) => n !== 0), [], `still nothing animates (${after.join(",")})`);
});

// ---- e: the sidebar stays still -----------------------------------------------------------------------------------------------------

test("avataranim (e): the sidebar avatars stay still: a plain img of the still file", async () => {
  const { page } = await open();
  await f.gotoRoom(page);
  await page.getByTestId("side-team-toggle").click();
  const rows = page.locator(".side-tm");
  await waitUntil("the sidebar rows", async () => (await rows.count()) > 0, 20_000);
  const imgs = await page.locator(".side-tm img.r-av").evaluateAll((els) => els.map((el) => (el as HTMLImageElement).getAttribute("src") ?? ""));
  assert.ok(imgs.length > 0, "the sidebar shows the team");
  for (const src of imgs) assert.match(src, /\/avatars\/[a-z]+\.webp$/, `the sidebar shows the still (${src})`);
  assert.equal(await page.locator(".side-tm .r-avl").count(), 0, "no layered avatar in the sidebar");
});

// ---- g: the waiting and the done look -----------------------------------------------------------------------------------------------

test("avataranim (g): the waiting look is amber, the done look bounces once and keeps the same head", async () => {
  const { page } = await open();
  await f.gotoRoom(page);
  const card = page.getByTestId(`room-card-${f.kit.pane}`);
  const lamp = card.locator(".r-avl-ind");
  /** the resolved colour of a light token (a probe element, never a literal) */
  const token = (name: string): Promise<string> => page.evaluate((n) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${n})`;
    document.body.appendChild(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  }, name);
  await f.drive(page, f.kit.pane, f.kitFile, "working");
  await lamp.waitFor({ state: "attached", timeout: 20_000 });
  // the drawer shows the avatar without the badge around it: there the head keeps its node when the look changes
  await card.click();
  await page.getByTestId("room-drawer").waitFor({ state: "visible", timeout: 20_000 });
  const head = page.getByTestId("room-drawer").locator("img.r-avl-head");
  await head.evaluate((el) => { (el as unknown as { __t?: number }).__t = 1; }); // the tag of the head node
  await f.drive(page, f.kit.pane, f.kitFile, "blocked");
  await f.waitLook(page, f.kit.pane, "l-waiting");
  assert.equal(await lamp.evaluate((el) => getComputedStyle(el).backgroundColor), await token("--av-lt-attn"), "the waiting lamp is the amber light");
  assert.equal(await head.evaluate((el) => (el as unknown as { __t?: number }).__t), 1, "the head is the same node after the look changed");
  // [lc76 t2] the one-shot bounce only fires for a change the page saw AFTER the avatar settled (avatarart.ts: SETTLE_MS = 2000), else the class never comes
  await page.waitForTimeout(2500);
  await f.drive(page, f.kit.pane, f.kitFile, "done");
  await f.waitLook(page, f.kit.pane, "l-done");
  assert.equal(await lamp.evaluate((el) => getComputedStyle(el).backgroundColor), await token("--av-lt-done"), "the done lamp is the green light");
  // [lc76 t2] the CSS property alone proves nothing: `animationIterationCount` reads "1" even when no animation is attached at all.
  // The animation must really be there and really run (the reduced motion removes it - case (d) - and then this case fails).
  let anims: { name: string; state: string; time: number; iterations: number }[] = [];
  await waitUntil("the done rig to really animate", async () => {
    anims = await card.locator(".r-avl-rig").evaluate((el) => el.getAnimations({ subtree: true }).map((a) => ({ name: (a as CSSAnimation).animationName, state: a.playState, time: Number(a.currentTime ?? 0), iterations: a.effect?.getTiming().iterations ?? 0 })));
    return anims.some((a) => a.state === "running" || (a.state === "finished" && a.time > 0));
  }, 10_000);
  assert.ok(anims.length > 0, `the done rig carries an animation (${JSON.stringify(anims)})`);
  assert.ok(anims.some((a) => a.iterations === 1), `the done rig bounces once (${JSON.stringify(anims)})`);
  assert.equal(await card.locator(".r-avl-done").count(), 1, "the done look has its layer");
  assert.equal(await head.evaluate((el) => (el as unknown as { __t?: number }).__t), 1, "the head is still the same node");
});

// ---- f: the phone -------------------------------------------------------------------------------------------------------------------

test("avataranim (f): on a 390 px phone the card avatar is 96 px, the portrait is a still frame and nothing overflows", async () => {
  const { page } = await open({ width: 390, height: 844 });
  await f.gotoRoom(page);
  await f.drive(page, f.milo.pane, f.miloFile, "working");
  const card = f.rootOf(page, f.milo.pane);
  await card.waitFor({ state: "attached", timeout: 20_000 });
  assert.equal(await card.evaluate((el) => getComputedStyle(el).width), "96px", "the phone card avatar is 96 px (room-team.css)");
  assert.ok((await f.classOf(page, f.milo.pane)).includes("t-live"), "the phone card avatar is live");
  // the briefing is compact on a phone: the lead's portrait is a frame (56 px) and it does not move
  const portrait = page.locator(".r-brief-av .r-avl");
  await portrait.waitFor({ state: "attached", timeout: 20_000 });
  assert.ok(((await portrait.getAttribute("class")) ?? "").includes("t-frame"), "the compact portrait is a frame");
  assert.equal(await portrait.evaluate((el) => el.getAnimations({ subtree: true }).length), 0, "the frame does not animate");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, "no horizontal overflow");
});
