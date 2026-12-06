/**
 * Strip C0/C1 controls, bidi marks and zero-width characters from a label coming
 * from herdr (pane, tab, workspace, session, agent names) and cap its length.
 * Output is safe to render as plain text anywhere in the UI.
 * U+061C/U+200E/U+200F bidi marks + U+200B-200D/U+FEFF zero-width (secrev L3).
 */
export function sanitizeLabel(s: string, max = 80): string {
  let out = s.replace(
    /[\u0000-\u001f\u007f\u0080-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,
    "",
  );
  if (out.length > max) {
    out = out.slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(out)) out = out.slice(0, -1); // the cut must not split a surrogate pair (a lone surrogate renders as garbage)
  }
  return out;
}
