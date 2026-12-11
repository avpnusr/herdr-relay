// One bounded fetch for every outbound poller (the Ollama balance call, the Claude usage call):
// a timeout, redirect refusal and a response size cap, so the hygiene is not copied per caller.
// Security rules (binding): ANY failure throws the fixed Error("fetch failed") -- no cause, no
// original message, so nothing a network layer may quote ever escapes. The helper never reads a
// secret and never checks TLS itself: callers call tlsVerificationDisabled() BEFORE reading one.
import { Buffer } from "node:buffer";

/** The body is present only for a 200 that stayed under the cap; undefined = oversize or a broken stream. */
export interface BoundedResponse { status: number; retryAfter: string | null; body?: string }

/** True when TLS verification is switched off process-wide: a secret must then never travel. */
export function tlsVerificationDisabled(): boolean {
  return process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0";
}

export async function boundedFetch(url: string, o: { headers: Record<string, string>; timeoutMs: number; maxBytes: number; fetchFn?: typeof fetch }): Promise<BoundedResponse> {
  const fetchFn = o.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(url, { headers: o.headers, redirect: "error", signal: AbortSignal.timeout(o.timeoutMs) });
  } catch {
    throw new Error("fetch failed"); // network, timeout, a redirect: fixed message, no cause
  }
  const retryAfter = res.headers.get("retry-after");
  if (res.status !== 200) {
    try { await res.body?.cancel(); } catch { /* already gone */ }
    return { status: res.status, retryAfter };
  }
  let body: string | undefined;
  try {
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      chunks.push(r.value);
      total += r.value.byteLength;
      if (total > o.maxBytes) {
        try { await reader.cancel(); } catch { /* already gone */ }
        break;
      }
    }
    if (total <= o.maxBytes) body = Buffer.concat(chunks).toString("utf8");
  } catch {
    body = undefined; // a broken stream is a failed read, not a throw
  }
  return { status: res.status, retryAfter, ...(body !== undefined ? { body } : {}) };
}
