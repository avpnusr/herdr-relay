// The art table of the animated avatars [lc69-T2]: which sizes get layers, which look a card state has, and the ordered layers of each look. Pure (no DOM, no CardState import), so node tests can load it.
// The only per-person facts here: Milo has his own layer set, and five crew people use `eyes-focus` (from the two preview generators). The files live in web/public/avatars/<file>/ (a test pins the folders against this table).
export type Look = "idle" | "working" | "waiting" | "done";
export type Tier = "still" | "frame" | "live";

export const AVATAR_SIZES: readonly number[] = [56, 64, 88, 96, 104, 112, 220];
/** At or above this size the layers animate; below it (inside the table) they show the state's static face. `Infinity` turns every animation off (rollback). */
export const LIVE_MIN = 88;

/** A size outside the table (the sidebar's 28, any odd value, NaN) keeps the old single `<img>`. */
export const tierOf = (size: number): Tier => (!AVATAR_SIZES.includes(size) ? "still" : size >= LIVE_MIN ? "live" : "frame");

const LOOKS: Readonly<Record<string, Look>> = { working: "working", input: "waiting", waiting: "waiting", blocked: "waiting", done: "done", idle: "idle", paused: "idle", unknown: "idle" };
/** Needing somebody (input, waiting, blocked) looks waiting; paused and unknown look idle (the CSS also freezes them). Anything else is idle. */
export const lookOf = (state: string): Look => (Object.hasOwn(LOOKS, state) ? LOOKS[state] : "idle");

export type ArtKind = "crew" | "milo";
const ART: Readonly<Record<string, { kind: ArtKind; focus: boolean }>> = {
  milo: { kind: "milo", focus: false },
  ...Object.fromEntries(["ada", "coral", "indigo", "lime", "peach", "pearl", "rose", "ruby", "sunny"].map((f) => [f, { kind: "crew", focus: false }])),
  ...Object.fromEntries(["kit", "pip", "sky", "slate", "teal"].map((f) => [f, { kind: "crew", focus: true }])),
};
export function artOf(file: string): { kind: ArtKind; focus: boolean } | undefined {
  return Object.hasOwn(ART, file) ? ART[file] : undefined;
}

/** `name` is the file under avatars/<file>/ without ".webp"; an "ind" layer renders a span (its picture is a CSS mask of that file). */
export interface Layer { kind: "img" | "ind"; cls: string; name: string }
const img = (name: string, cls: string): Layer => ({ kind: "img", cls, name });
const ind = (): Layer => ({ kind: "ind", cls: "r-avl-ind", name: "indicator" });
const dots = (name: string, cls: string, a: string, b: string, c: string): Layer[] => [img(name, `${cls} ${a}`), img(name, `${cls} ${b}`), img(name, `${cls} ${c}`)];

/** ONLY the layers of this look, in paint order; [] for a person without art. */
export function layersOf(file: string, look: Look): readonly Layer[] {
  const art = artOf(file);
  if (art === undefined) return [];
  const head = img("head", "r-avl-head");
  if (art.kind === "milo") {
    switch (look) {
      case "idle": return [head, img("eyes-open", "r-avl-eo"), img("eyes-closed", "r-avl-ec"), img("mouth-a", "r-avl-m")];
      case "working": return [head, img("ball-blue", "r-avl-ant"), img("eyes-open", "r-avl-eo"), img("eyes-closed", "r-avl-ec"), ...dots("dot", "r-avl-d", "r-avl-d1", "r-avl-d2", "r-avl-d3")];
      case "waiting": return [head, img("ball-amber", "r-avl-ant"), img("eye-l", "r-avl-el"), img("eye-r", "r-avl-er"), img("eyes-closed", "r-avl-ec"), img("mouth-b", "r-avl-m")];
      case "done": return [head, img("ball-green", "r-avl-ant"), img("face-done", "r-avl-fd r-avl-eyes-done"), img("face-done", "r-avl-fd r-avl-mouth-done")];
    }
  }
  const eyes = img(art.focus ? "eyes-focus" : "eyes", "r-avl-eyes");
  const blink = img("blink", "r-avl-blink");
  switch (look) {
    case "idle": return [head, img("original", "r-avl-orig"), blink, img("smile", "r-avl-smile")];
    case "working": return [head, ind(), eyes, blink, ...dots("dot", "r-avl-dot", "r-avl-da", "r-avl-db", "r-avl-dc")];
    case "waiting": return [head, ind(), eyes, blink, img("mouth", "r-avl-mouth")];
    case "done": return [head, ind(), img("done", "r-avl-done")];
  }
}

export const layerUrl = (file: string, name: string): string => `./avatars/${file}/${name}.webp`;

/** The one-shots [lc76 design D]: a change the page SAW, never the state it found at load. Data that is still arriving (the settle time) is not a change. */
export const SETTLE_MS = 2000;
export const SHOT_MS = 1500; // long enough for the bounce; a card that moves to the other section inside it plays it there, later re-mounts do not replay
type Shot = "done" | "nod" | "ping";
export type ShotMemory = Map<string, { since: number; state: string; task?: string; ping?: number; until: Partial<Record<Shot, number>> }>;
const SHOT_CLASS: Readonly<Record<Shot, string>> = { done: "is-just-done", nod: "is-nod", ping: "is-ping" };

/** The extra classes of this avatar now. `task` = the assignment id, `ping` = the time of the newest message TO this agent; both optional. */
export function oneShots(memory: ShotMemory, key: string, seen: { state: string; task?: string; ping?: number }, now: number): string {
  let m = memory.get(key);
  if (m === undefined) {
    memory.set(key, (m = { since: now, state: seen.state, until: {} }));
  } else if (now - m.since >= SETTLE_MS) {
    if (seen.state === "done" && m.state === "working") m.until.done = now + SHOT_MS;
    if (seen.task !== undefined && seen.task !== m.task) m.until.nod = now + SHOT_MS; // an assignment appeared or was replaced
    if (seen.ping !== undefined && m.ping !== undefined && seen.ping > m.ping) m.until.ping = now + SHOT_MS;
  }
  m.state = seen.state;
  if (seen.task !== undefined) m.task = seen.task;
  if (seen.ping !== undefined) m.ping = Math.max(seen.ping, m.ping ?? seen.ping);
  return (Object.keys(SHOT_CLASS) as Shot[]).filter((s) => (m.until[s] ?? 0) > now).map((s) => SHOT_CLASS[s]).join(" ");
}
