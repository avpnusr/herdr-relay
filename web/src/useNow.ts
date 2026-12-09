import { useEffect, useState } from "preact/hooks";

/** The current time, re-read every `intervalMs` (a usage "as of", a countdown or a reset flips without a new push). `refresh` re-reads it at once (a one-shot timer). */
export function useNow(intervalMs: number): [number, () => void] {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return [now, () => setNow(Date.now())];
}
