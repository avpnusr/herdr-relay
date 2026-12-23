// lc69-T2: the avatar art table: size tier, state -> look, the ordered layer list per person, and the real files on disk (a missing or leftover layer, or a non-WebP file, fails here).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, openSync, closeSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { AVATAR_SIZES, artOf, layersOf, layerUrl, LIVE_MIN, lookOf, tierOf, type Look } from "./avatarart.ts";
import { PERSONAS, SPARES } from "./personas.ts";

const FILES = [...new Set([...PERSONAS, ...SPARES].map((p) => p.file))]; // [lc84] gate shares the lime art
const FOCUS = ["kit", "pip", "sky", "slate", "teal"];
const LOOKS: Look[] = ["idle", "working", "waiting", "done"];
const names = (file: string, look: Look) => layersOf(file, look).map((l) => l.name);

test("tierOf is table driven: 56/64 frame, 88+ live, everything not in the table (and garbage) the old still", () => {
  for (const s of [28, 40, 48, 55, 56.5, Number.NaN, 0, -1, 72, 200, Infinity]) assert.equal(tierOf(s), "still", String(s));
  for (const s of [56, 64]) assert.equal(tierOf(s), "frame", String(s));
  for (const s of [88, 96, 104, 112, 220]) assert.equal(tierOf(s), "live", String(s));
  assert.deepEqual(AVATAR_SIZES, [56, 64, 88, 96, 104, 112, 220]);
  assert.equal(LIVE_MIN, 88);
});

test("lookOf: working, the waiting group (input, waiting, blocked), done, the idle group (idle, paused, unknown); anything else idle", () => {
  const want: Record<string, Look> = { working: "working", input: "waiting", waiting: "waiting", blocked: "waiting", done: "done", idle: "idle", paused: "idle", unknown: "idle" };
  for (const [s, l] of Object.entries(want)) assert.equal(lookOf(s), l, s);
  for (const s of ["", "__proto__", "constructor", "WORKING"]) assert.equal(lookOf(s), "idle", s);
});

test("artOf: the 15 people (milo apart), the five focus eyes, hostile keys give nothing", () => {
  for (const f of FILES) {
    const a = artOf(f);
    assert.ok(a, f);
    assert.equal(a.kind, f === "milo" ? "milo" : "crew", f);
    assert.equal(a.focus, FOCUS.includes(f), f);
  }
  assert.equal(FILES.length, 15);
  for (const f of ["toString", "__proto__", "constructor", "hasOwnProperty", "ada/../x", "ada.webp", "Ada", "", " ada"]) assert.equal(artOf(f), undefined, JSON.stringify(f));
});

test("layersOf crew: idle 4, working 7, waiting 5, done 3, in paint order, only the current look", () => {
  assert.deepEqual(names("ada", "idle"), ["head", "original", "blink", "smile"]);
  assert.deepEqual(names("ada", "working"), ["head", "indicator", "eyes", "blink", "dot", "dot", "dot"]);
  assert.deepEqual(names("ada", "waiting"), ["head", "indicator", "eyes", "blink", "mouth"]);
  assert.deepEqual(names("ada", "done"), ["head", "indicator", "done"]);
  assert.deepEqual(layersOf("ada", "working").map((l) => l.kind), ["img", "ind", "img", "img", "img", "img", "img"]);
  assert.deepEqual(layersOf("ada", "working").slice(4).map((l) => l.cls), ["r-avl-dot r-avl-da", "r-avl-dot r-avl-db", "r-avl-dot r-avl-dc"]);
  assert.deepEqual(layersOf("ada", "idle").map((l) => l.cls), ["r-avl-head", "r-avl-orig", "r-avl-blink", "r-avl-smile"]);
  for (const f of FILES.filter((x) => x !== "milo")) for (const [look, n] of [["idle", 4], ["working", 7], ["waiting", 5], ["done", 3]] as const) assert.equal(layersOf(f, look).length, n, `${f} ${look}`);
});

test("layersOf: the focus five use eyes-focus, the others eyes", () => {
  for (const f of FILES.filter((x) => x !== "milo")) {
    const eyes = names(f, "working")[2];
    assert.equal(eyes, FOCUS.includes(f) ? "eyes-focus" : "eyes", f);
    assert.equal(names(f, "waiting")[2], eyes, f);
  }
});

test("layersOf milo: his own set, idle 4, working 7, waiting 6, done 4", () => {
  assert.deepEqual(names("milo", "idle"), ["head", "eyes-open", "eyes-closed", "mouth-a"]);
  assert.deepEqual(names("milo", "working"), ["head", "ball-blue", "eyes-open", "eyes-closed", "dot", "dot", "dot"]);
  assert.deepEqual(names("milo", "waiting"), ["head", "ball-amber", "eye-l", "eye-r", "eyes-closed", "mouth-b"]);
  assert.deepEqual(names("milo", "done"), ["head", "ball-green", "face-done", "face-done"]);
  assert.deepEqual(layersOf("milo", "working").slice(4).map((l) => l.cls), ["r-avl-d r-avl-d1", "r-avl-d r-avl-d2", "r-avl-d r-avl-d3"]);
  assert.deepEqual(layersOf("milo", "done").slice(2).map((l) => l.cls), ["r-avl-fd r-avl-eyes-done", "r-avl-fd r-avl-mouth-done"]);
  assert.deepEqual(layersOf("milo", "waiting").map((l) => l.cls), ["r-avl-head", "r-avl-ant", "r-avl-el", "r-avl-er", "r-avl-ec", "r-avl-m"]);
});

test("layersOf: head first, the indicator only for non-idle crew, safe names and classes, unknown file -> []", () => {
  for (const f of FILES) for (const look of LOOKS) {
    const ls = layersOf(f, look);
    assert.equal(ls[0]?.name, "head", `${f} ${look}`);
    assert.equal(ls.some((l) => l.kind === "ind"), f !== "milo" && look !== "idle", `${f} ${look} ind`);
    for (const l of ls) {
      assert.match(l.name, /^[a-z0-9-]+$/, l.name);
      for (const c of l.cls.split(" ")) assert.match(c, /^r-avl-[a-z0-9-]+$/, c);
    }
  }
  for (const f of ["__proto__", "toString", "ada/../x", ""]) for (const look of LOOKS) assert.deepEqual(layersOf(f, look), [], f);
});

test("layerUrl is a relative path under avatars/<file>/", () => {
  assert.equal(layerUrl("ada", "head"), "./avatars/ada/head.webp");
});

// ---- the real files ---------------------------------------------------------------------------------------------------------------------
const dir = new URL("../../public/avatars/", import.meta.url);
const MILO_CAP = 150_000; // the default; the lead raises it (measured + 10 %) if his folder is ever above
const head12 = (p: URL): string => { const b = Buffer.alloc(12); const fd = openSync(p, "r"); try { readSync(fd, b, 0, 12, 0); } finally { closeSync(fd); } return `${b.toString("latin1", 0, 4)}|${b.toString("latin1", 8, 12)}`; };

test("disk coverage: every person's folder holds exactly the files of the four looks, all real WebP, within the byte budget", () => {
  let total = 0;
  for (const f of FILES) {
    const d = new URL(`${f}/`, dir);
    assert.ok(existsSync(d), `${f} folder`);
    const want = [...new Set(LOOKS.flatMap((l) => layersOf(f, l).map((x) => `${x.name}.webp`)))].sort();
    assert.deepEqual(readdirSync(d).sort(), want, `${f} files`);
    let bytes = 0;
    for (const n of want) { const p = new URL(n, d); assert.equal(head12(p), "RIFF|WEBP", `${f}/${n}`); bytes += statSync(p).size; }
    assert.ok(bytes < (f === "milo" ? MILO_CAP : 150_000), `${f} ${bytes} bytes`);
    total += bytes;
    assert.ok(existsSync(new URL(`${f}.webp`, dir)), `${f}.webp still`);
  }
  assert.ok(total <= 2_200_000, `all folders ${total} bytes`);
});

// ---- Avatar.tsx source (node cannot render it: pinned as text, like avatarbadge.test.ts) -------------------------------------------------
const av = readFileSync(new URL("Avatar.tsx", import.meta.url), "utf8");

test("Avatar.tsx: no style attribute, innerHTML or test id; accessible root; lazy decoded layers; the css comes with the component", () => {
  assert.doesNotMatch(av, /\sstyle=|innerHTML|data-testid/);
  assert.match(av, /role="img"/);
  assert.match(av, /aria-label=\{`\$\{card\.label\}, \$\{card\.role\}`\}/);
  assert.match(av, /loading="lazy"/);
  assert.match(av, /decoding="async"/);
  assert.equal(av.split("draggable={false}").length - 1, 2, "the still and the layer");
  assert.match(av, /alt=""/);
  assert.match(av, /tierOf\(size\)/);
  assert.match(av, /layersOf\(/);
  assert.match(av, /import "\.\/room-avatar\.css"/);
  assert.equal((av.match(/import "[^"]+\.css"/g) ?? []).length, 1, "the only css import");
});

test("Avatar.tsx: the still branch and the no-badge return are untouched; the layers are keyed with the look so a state change remounts them", () => {
  assert.match(av, /class=\{`r-av is-\$\{card\.state\}`\}/);
  assert.match(av, /src=\{avatarUrl\(card\.persona\)\}/);
  assert.match(av, /badge === undefined\) return img/);
  assert.match(av, /class=\{`r-av r-avl r-avl-\$\{card\.persona\.file\} r-avs-\$\{size\} is-\$\{card\.state\} l-\$\{look\} t-\$\{tier\}\$\{shots === "" \? "" : ` \$\{shots\}`\}`\}/);
  assert.match(av, /key=\{`\$\{look\}\$\{i\}`\}/);
  assert.equal((av.match(/lookOf\(/g) ?? []).length, 1, "lookOf is computed once");
});

test("every <Avatar size> literal is in the art table or below 48 (a size outside it silently renders the old still)", () => {
  const dir = new URL("./", import.meta.url);
  const sources = [...readdirSync(dir).filter((n) => n.endsWith(".tsx")).map((n) => new URL(n, dir)), new URL("../SidebarTeam.tsx", import.meta.url)];
  let calls = 0;
  for (const u of sources) for (const m of readFileSync(u, "utf8").matchAll(/<Avatar\b[^>]*?\bsize=\{([^}]*)\}/g)) {
    calls++;
    const nums = m[1].match(/\d+/g) ?? [];
    assert.ok(nums.length > 0, `${u.pathname}: size ${m[1]} has no literal`);
    for (const n of nums) assert.ok(AVATAR_SIZES.includes(+n) || +n < 48, `${u.pathname.split("/").pop()}: size ${n} is not in AVATAR_SIZES`);
  }
  assert.ok(calls >= 6, `Avatar call sites found: ${calls}`);
});
