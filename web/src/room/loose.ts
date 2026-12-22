// Loose-input helpers of the pure room view models (handoffs, usage): they read answers that may be partial, so nothing here trusts a shape [lc62 X2].
export const isStr = (v: unknown): v is string => typeof v === "string";
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const rec = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined);
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
