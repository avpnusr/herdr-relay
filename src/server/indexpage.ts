// Renders the saved palette into index.html per request (settings panel spec): the first
// paint already has the right colors, no flash, no client-side guess. The palette id comes
// from the validated enum only; no string from a file or a request ever reaches the HTML.
// undefined = "could not render, serve the file unchanged" (the caller logs one warning).
import { PALETTES, type PaletteId } from "../shared/settings.ts";

const HTML_TAG = /<html\b[^>]*>/; // first match only, no /g
const THEME_METAS = /<meta\s+name="theme-color"[^>]*>[^\S\n]*(?:\n[^\S\n]*)?/g;

export function renderIndex(html: string, palette: PaletteId): string | undefined {
  const tag = HTML_TAG.exec(html);
  if (tag === null) return undefined;
  if (!THEME_METAS.test(html)) return undefined; // no metas to replace: the anchor is missing
  THEME_METAS.lastIndex = 0; // /g regexes keep state; reset after the .test above
  // auto: TWO media metas (light first, then dark); every other palette: ONE bare meta
  const meta = palette === "auto"
    ? `<meta name="theme-color" content="${PALETTES.auto.statusBar}" media="(prefers-color-scheme: light)">\n  <meta name="theme-color" content="${PALETTES.auto.statusBarDark ?? PALETTES.auto.statusBar}" media="(prefers-color-scheme: dark)">`
    : `<meta name="theme-color" content="${PALETTES[palette].statusBar}">`;
  // an already-attributed page (a rebuilt dist while the server runs) is rewritten, never doubled;
  // replacer functions everywhere: a $& / $' / $1 inside the tag can never be expanded
  const newTag = tag[0].includes("data-palette=")
    ? tag[0].replace(/data-palette="[^"]*"/, () => `data-palette="${palette}"`)
    : tag[0].replace(/^<html\b/, () => `<html data-palette="${palette}"`);
  let first = true;
  return html.replace(HTML_TAG, () => newTag).replace(THEME_METAS, () => (first ? (first = false, `${meta}\n  `) : ""));
}
