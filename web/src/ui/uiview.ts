// Class logic of the shared parts (Button, IconButton, Chip, Card, SectionHeader): pure, so tests can run it. The look is ui.css; every class starts with `ui-`.
export const VARIANTS = ["primary", "secondary", "ghost", "danger"] as const;
export const SIZES = ["sm", "md"] as const;
export const TONES = ["neutral", "work", "done", "attn", "err", "pause", "accent"] as const;
export type Variant = (typeof VARIANTS)[number];
export type Size = (typeof SIZES)[number];
export type Tone = (typeof TONES)[number];

export const cx = (...parts: (string | false | undefined)[]): string => parts.filter(Boolean).join(" ");

const pick = <T extends string>(list: readonly T[], v: T | undefined, fallback: T): T => (v !== undefined && list.includes(v) ? v : fallback);

export const buttonClass = (variant?: Variant, size?: Size, extra?: string): string =>
  cx("ui-btn", `ui-btn-${pick(VARIANTS, variant, "secondary")}`, `ui-btn-${pick(SIZES, size, "md")}`, extra);

export const chipClass = (tone?: Tone, extra?: string): string => cx("ui-chip", `ui-tone-${pick(TONES, tone, "neutral")}`, extra);

/** A neutral card has no tone class: the plain surface. */
export const cardClass = (tone?: Tone, extra?: string): string => {
  const t = pick(TONES, tone, "neutral");
  return cx("ui-card", t !== "neutral" && `ui-tone-${t}`, extra);
};
