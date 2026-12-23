// Animated pictures of the avatars for README and wiki: docs/screenshots/avatar-states.webp and avatar-team.webp.
// Run: node scripts/shoot-docs-avatars.mts   (optional: an output directory). No server, no session: the real art,
// the real layer table (avatarart.ts) and the real CSS in a plain page. Every animation is stepped by hand, so a loop
// is seamless, and the frames are packed into an animated WebP here (the host has no image tool).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { layersOf, type Look } from "../web/src/room/avatarart.ts";
import { PERSONAS, SPARES, type Persona } from "../web/src/room/personas.ts";

const ROOT = join(import.meta.dirname, "..");
const OUT = process.argv[2] ?? join(ROOT, "docs/screenshots");
const LOOP_MS = 6000;
const FRAMES = 72;

const avatar = (p: Persona, state: string, look: Look, extra = ""): string =>
  `<span class="r-av r-avl r-avl-${p.file} r-avs-112 is-${state} l-${look} t-live ${extra}"><span class="r-avl-rig">${layersOf(p.file, look)
    .map((l) => (l.kind === "ind" ? `<span class="${l.cls}"></span>` : `<img class="${l.cls}" src="/avatars/${p.file}/${l.name}.webp" alt="">`))
    .join("")}</span></span>`;

const who = (role: string): Persona => PERSONAS.find((p) => p.role === role)!;

const STATES: ReadonlyArray<{ title: string; note: string; state: string; look: Look; extra?: string }> = [
  { title: "Idle", note: "breathes and blinks", state: "idle", look: "idle" },
  { title: "Working", note: "looks around, blue light", state: "working", look: "working" },
  { title: "Needs you or waits", note: "tilts, amber light", state: "input", look: "waiting" },
  { title: "Finished", note: "one bounce, green light", state: "done", look: "done", extra: "is-just-done" },
  { title: "Paused or unknown", note: "holds still", state: "paused", look: "idle" },
];

const statesBody = `<main class="grid" style="grid-template-columns: repeat(5, 180px)">
${STATES.map((s) => `<h2>${s.title}<small>${s.note}</small></h2>`).join("")}
${[who("lead"), who("backend"), who("frontend")].map((p) => STATES.map((s) => `<div>${avatar(p, s.state, s.look, s.extra)}<b>${p.name}</b></div>`).join("")).join("")}
</main>`;

// everybody once, in a mix of states, so the picture looks like a team at work
const MIX = [1, 1, 2, 1, 0, 3, 1, 0, 2, 1, 3, 0, 1, 2, 3];
const teamBody = `<main class="grid" style="grid-template-columns: repeat(5, 180px)">
${[...PERSONAS.filter((p) => p.role !== "gate"), ...SPARES].map((p, i) => { const s = STATES[MIX[i]]; return `<div>${avatar(p, s.state, s.look, s.extra)}<b>${p.name}</b><small>${p.role || "spare"}</small></div>`; }).join("")}
</main>`;

const page = (body: string): string => `<!doctype html><html data-palette="light"><head><meta charset="utf-8">
<link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/room-avatar.css">
<style>
  html, body { margin: 0; padding: 0; background: var(--surface); color: var(--fg); font-family: system-ui, sans-serif; }
  .grid { display: inline-grid; gap: 14px 0; padding: 18px 10px; justify-items: center; text-align: center; }
  h2 { margin: 0; font-size: 15px; align-self: start; }
  small { display: block; font-size: 12px; font-weight: 400; color: var(--muted); }
  div { display: grid; justify-items: center; gap: 4px; font-size: 13px; }
</style></head><body>${body}</body></html>`;

/** RIFF chunk, padded to an even length. */
function chunk(id: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "ascii");
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
}
const u24 = (...values: number[]): Buffer => {
  const b = Buffer.alloc(values.length * 3);
  values.forEach((v, i) => b.writeUIntLE(v, i * 3, 3));
  return b;
};
interface Frame { still: Buffer; x: number; y: number; w: number; h: number; ms: number }
/** The picture chunk of a still WebP; the header chunks around it (VP8X, colour profile) are dropped. */
function picture(still: Buffer): Buffer {
  for (let at = 12; at + 8 <= still.length; ) {
    const size = still.readUInt32LE(at + 4);
    const end = at + 8 + size + (size & 1);
    if (still.toString("ascii", at, at + 3) === "VP8" && still[at + 3] !== 0x58) return still.subarray(at, end);
    at = end;
  }
  throw new Error("no picture in the WebP frame");
}
/** Still opaque WebP frames → one animated WebP that loops for ever. */
function animate(width: number, height: number, frames: readonly Frame[]): Buffer {
  const anmf = frames.map((f) => {
    const flags = Buffer.from([0x02]); // do not blend: the rectangle replaces what is there
    return chunk("ANMF", Buffer.concat([u24(f.x / 2, f.y / 2, f.w - 1, f.h - 1, f.ms), flags, picture(f.still)]));
  });
  const body = Buffer.concat([
    Buffer.from("WEBP", "ascii"),
    chunk("VP8X", Buffer.concat([Buffer.from([0x02, 0, 0, 0]), u24(width - 1, height - 1)])), // 0x02 = animated
    chunk("ANIM", Buffer.from([255, 255, 255, 255, 0, 0])), // background, loop count 0 = for ever
    ...anmf,
  ]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

const browser = await chromium.launch();
try {
  for (const [name, body] of [["avatar-states", statesBody], ["avatar-team", teamBody]] as const) {
    const tab = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    const missing: string[] = [];
    await tab.route("**/*", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/") return route.fulfill({ contentType: "text/html", body: page(body) });
      const file = path === "/base.css" ? "web/src/base.css" : path === "/room-avatar.css" ? "web/src/room/room-avatar.css" : `web/public${path}`;
      try {
        return route.fulfill({ contentType: path.endsWith(".css") ? "text/css" : "image/webp", body: readFileSync(join(ROOT, file)) });
      } catch {
        missing.push(path);
        return route.fulfill({ status: 404 });
      }
    });
    await tab.goto("https://docs.invalid/");
    await tab.evaluate(() => Promise.all([...document.images].map((i) => i.decode())));
    const box = (await tab.locator("main").boundingBox())!;
    const clip = { x: 0, y: 0, width: Math.ceil(box.width / 2) * 2, height: Math.ceil(box.height / 2) * 2 };

    const shots: Buffer[] = [];
    for (let i = 0; i < FRAMES; i++) {
      await tab.evaluate(([t, loop]) => {
        for (const a of document.getAnimations()) {
          const { duration, delay = 0, iterations } = a.effect!.getTiming();
          a.pause();
          if (iterations !== Infinity) { a.currentTime = t; continue; }
          const d = duration as number;
          const k = (Math.max(1, Math.round(loop / d)) * d) / loop; // whole cycles per loop, so the end meets the start
          a.currentTime = delay + ((((t * k - delay) % d) + d) % d);
        }
      }, [(i * LOOP_MS) / FRAMES, LOOP_MS]);
      shots.push(await tab.screenshot({ clip }));
    }

    // each frame stores only the rectangle that changed; an unchanged frame lengthens the one before
    const frames: Frame[] = [];
    let before: Buffer | undefined;
    for (const shot of shots) {
      const ms = Math.round(LOOP_MS / FRAMES);
      const part = await tab.evaluate(async ([now, prev]) => {
        const read = async (b64: string) => {
          const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
          const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d", { alpha: false })!;
          c.drawImage(bmp, 0, 0);
          return { bmp, px: c.getImageData(0, 0, bmp.width, bmp.height).data };
        };
        const a = await read(now!);
        const { width, height } = a.bmp;
        let x0 = width, y0 = height, x1 = -1, y1 = -1;
        if (prev === undefined) { x0 = 0; y0 = 0; x1 = width - 1; y1 = height - 1; }
        else {
          const b = await read(prev);
          for (let i = 0; i < a.px.length; i += 4) {
            if (a.px[i] === b.px[i] && a.px[i + 1] === b.px[i + 1] && a.px[i + 2] === b.px[i + 2]) continue;
            const x = (i / 4) % width, y = Math.floor(i / 4 / width);
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        if (x1 < 0) return null;
        x0 -= x0 % 2; y0 -= y0 % 2; // WebP frame offsets are even
        const w = x1 - x0 + 1, h = y1 - y0 + 1;
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d", { alpha: false })!.drawImage(a.bmp, x0, y0, w, h, 0, 0, w, h);
        return { x: x0, y: y0, w, h, b64: canvas.toDataURL("image/webp", 0.82).split(",")[1] };
      }, [shot.toString("base64"), before?.toString("base64")] as const);
      before = shot;
      if (part === null) frames.at(-1)!.ms += ms;
      else frames.push({ still: Buffer.from(part.b64, "base64"), x: part.x, y: part.y, w: part.w, h: part.h, ms });
    }

    const file = animate(clip.width, clip.height, frames);
    // self-check: a real decoder reads it back, with every frame and an endless loop
    const read = await tab.evaluate(async (b64) => {
      const data = await (await fetch(`data:image/webp;base64,${b64}`)).arrayBuffer();
      const decoder = new ImageDecoder({ data, type: "image/webp" });
      await decoder.tracks.ready;
      await decoder.completed;
      const track = decoder.tracks.selectedTrack!;
      const last = await decoder.decode({ frameIndex: track.frameCount - 1 });
      return { frames: track.frameCount, forever: track.repetitionCount === Infinity, width: last.image.displayWidth };
    }, file.toString("base64"));
    if (missing.length > 0) throw new Error(`missing art: ${missing.join(", ")}`);
    if (read.frames !== frames.length || !read.forever || read.width !== clip.width || frames.length < 10) throw new Error(`bad ${name}: ${JSON.stringify(read)} of ${frames.length}`);
    writeFileSync(join(OUT, `${name}.webp`), file);
    console.log(`${name}.webp ${clip.width}x${clip.height} ${frames.length} frames ${(file.length / 1024).toFixed(0)} KiB`);
    await tab.close();
  }
} finally {
  await browser.close();
}
