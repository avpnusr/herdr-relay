// Audit log (spec M5): one JSON line per event to stdout (lands in the user journal,
// which agents cannot edit). Every value is sanitized (control chars stripped),
// escaped (JSON.stringify) and capped. Fields that could carry terminal bytes,
// input, paste, prompt text or credentials are refused outright — logging one is
// always a bug, so the key stays visible with a "[refused]" marker.
import { sanitizeLabel } from "../shared/text.ts";

const DENY_KEYS = new Set([
  "bytes", "data", "input", "text", "paste", "prompt", "token", "cookie", "session_token",
  "query", "querystring", "header", "headers", "stderr", "stdin", "stdout", "secret", "password",
  "endpoint", "p256dh", "auth", "privatekey", "publickey", // push: endpoints and VAPID/subscription keys never reach the journal
  "label", // tab rename: the label never reaches the journal
  "note", // ideas: the note never reaches the journal
  // agent API: credentials of its clients and the text of their requests
  "authorization", "bearer", "verifier", "client_secret", "code_verifier", "access_token", "refresh_token",
  "title", "brief", "expect", "expectedoutcome",
]);

export interface Audit {
  log(event: string, fields?: Record<string, string | number>, browser?: string): void;
}

export function createAudit(out: (line: string) => void, cap = 200): Audit {
  const clean = (v: string): string => sanitizeLabel(v, cap);
  return {
    log(event, fields, browser) {
      const rec: Record<string, string | number> = { event: clean(event) };
      if (browser !== undefined) rec.browser = clean(browser);
      for (const [k, v] of Object.entries(fields ?? {})) {
        if (DENY_KEYS.has(k.toLowerCase())) {
          rec[k] = "[refused]";
          continue;
        }
        if (typeof v === "number" && Number.isFinite(v)) {
          rec[k] = v;
          continue;
        }
        rec[k] = clean(String(v));
      }
      out(JSON.stringify(rec));
    },
  };
}
