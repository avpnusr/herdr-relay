// A step that waits for something done outside (a command, a web page) checks again by itself: every 10 s while the page is visible, for at most 10 minutes.
export const RECHECK_MS = 10_000;
export const RECHECK_TIMES = 60;

/** Returns the stop function. */
export function startRecheck(run: () => void, visible: () => boolean = () => !document.hidden): () => void {
  let ticks = 0;
  const t = setInterval(() => {
    if (++ticks >= RECHECK_TIMES) clearInterval(t);
    if (visible()) run();
  }, RECHECK_MS);
  return () => clearInterval(t);
}
