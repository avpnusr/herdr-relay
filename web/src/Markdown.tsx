// A message body with its markdown rendered [lc65 M2; lc76 1e, fx3]: the same component in the room, the conversation, the Reply dialog. The text is untrusted: it becomes elements and
// text nodes only (see mdrender.ts); http(s) links become native anchors showing the destination. `truncated` says the server cap cut the text, so a trailing bare URL stays text;
// `links` is false inside a folded/clipped box (a clipped link could hide the real host). The caller keeps its own clipping; a code block scrolls inside the box.
import { useMemo, useState } from "preact/hooks";
import { renderMd } from "./mdrender.ts";
import "./markdown.css";

function CopyCode({ code }: { code: string }) {
  const [said, setSaid] = useState("Copy code");
  return <button type="button" class="md-copy" data-testid="conv-copy" aria-live="polite" onClick={() => void navigator.clipboard.writeText(code).then(() => setSaid("Copied"), () => setSaid("Copy failed"))}>{said}</button>;
}
const copyButton = (code: string) => <CopyCode code={code} />;

/** `copy` adds a button to every code block; there is none without a clipboard (plain http). `truncated` = server cut the text; `links` false in a folded box. */
export function Markdown({ text, class: cls, copy = false, truncated = false, links = true }: { text: string; class?: string; copy?: boolean; truncated?: boolean; links?: boolean }) {
  const withCopy = copy && typeof navigator !== "undefined" && navigator.clipboard !== undefined;
  const nodes = useMemo(() => renderMd(text, withCopy ? copyButton : undefined, { links, truncated }), [text, withCopy, truncated, links]); // the 5 s store refresh hands the same text again: parse once
  return <div class={cls === undefined ? "md" : `md ${cls}`} dir="auto">{nodes}</div>;
}
