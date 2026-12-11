import { useEffect, useState } from "preact/hooks";
import { nowMs } from "./clock.ts";

/** The server's current time, re-read every `intervalMs` (a usage "as of", a countdown or a reset flips without a new push). `refresh` re-reads it at once (a one-shot timer). */
export function useNow(intervalMs: number): [number, () => void] {
  const [now, setNow] = useState(nowMs());
  useEffect(() => { const t = setInterval(() => setNow(nowMs()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return [now, () => setNow(nowMs())];
}
