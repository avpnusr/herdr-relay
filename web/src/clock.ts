/** The server's clock for the usage meters: a device with a wrong clock would flip a window's reset early or late. `offset` = server minus device, 0 until a frame arrived. */
const MAX_SKEW_MS = 24 * 3_600_000; // a bigger gap is garbage (a bad frame), not a clock that is merely wrong
let offset = 0;

/** Learn the offset from the server's `serverNow` (epoch ms); anything that is not a finite number or a plausible offset is ignored. */
export function setServerNow(serverNowMs: unknown, localNowMs = Date.now()): void {
  if (typeof serverNowMs !== "number" || !Number.isFinite(serverNowMs)) return;
  const o = serverNowMs - localNowMs;
  if (Math.abs(o) > MAX_SKEW_MS) return;
  offset = o;
}

/** The current time on the server's clock (epoch ms). */
export const nowMs = (): number => Date.now() + offset;
