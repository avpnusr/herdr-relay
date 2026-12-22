// The browser tab title with the owner's open asks [lc67 p5 T7]: "(N) " + the title as it was read once; never built from the current title, so it cannot double-prefix.
// Pure over a `{ title }` (the real document, or a fake in the tests); no document = no-op.
export interface TitleDoc { title: string }

const PREFIX = /^\(\d+\) /;

export const titleWith = (base: string, n: number): string => (Number.isInteger(n) && n > 0 ? `(${n}) ${base}` : base);

export function askTitle(doc: TitleDoc | undefined): { set(n: number): void; restore(): void } {
  let base: string | undefined;
  return {
    set(n) {
      if (doc === undefined) return;
      base ??= doc.title.replace(PREFIX, ""); // read once; a prefix left by an older tab is not part of the title
      doc.title = titleWith(base, n);
    },
    restore() {
      if (doc !== undefined && base !== undefined) doc.title = base;
      base = undefined;
    },
  };
}
