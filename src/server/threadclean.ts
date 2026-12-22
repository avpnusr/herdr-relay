// lc64: the one text-cleaning chain for hostile session-file text (shared by threadparse and
// threadtool, so neither imports the other).
import { BIDI, STRIP } from "./conversation-render.ts";

// zero-width, invisible operators, soft hyphen, Hangul fillers and tag characters (conversation-render's STRIP/BIDI do not cover them)
const INVISIBLE = /[\u200B-\u200D\u2060-\u2064\uFEFF\u00AD\u180E\u115F\u1160\u3164\uFFA0\u{E0000}-\u{E007F}]/gu;
// lone surrogates in either direction (valid pairs are left alone)
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export const cleanText = (s: string): string =>
  s.replace(STRIP, "").replace(BIDI, "").replace(INVISIBLE, "").replace(LONE, "");
