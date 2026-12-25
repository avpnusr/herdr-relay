// A handed-in file [lc98-f1w]: its URL (ids and numbers only, never a name) and the capped read of a text one (design 3.6). Images go to <img>, PDFs to a new tab.
import type { FileContent } from "./types.ts";

export const TEXT_CAP = 512 * 1024;

export const artifactUrl = (session: string, assignment: string, rev: number, index: number, download = false): string =>
  `/api/artifact?s=${encodeURIComponent(session)}&a=${assignment}&r=${rev}&f=${index}${download ? "&dl=1" : ""}`;

export async function fetchText(url: string, fetchFn: typeof fetch = fetch, signal?: AbortSignal): Promise<FileContent> {
  try {
    const res = await fetchFn(url, { credentials: "same-origin", ...(signal !== undefined ? { signal } : {}) });
    if (res.status === 404 || res.status === 410) return { state: "missing" };
    if (!res.ok) return { state: "error" };
    const reader = res.body?.getReader();
    if (reader === undefined) return { state: "ready", text: "" };
    const decoder = new TextDecoder();
    let text = "", left = TEXT_CAP;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { state: "ready", text: text + decoder.decode() };
      if (value.length > left) {
        void reader.cancel().catch(() => {});
        return { state: "ready", text: text + decoder.decode(value.subarray(0, left), { stream: true }), shortened: true };
      }
      left -= value.length;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return { state: "error" };
  }
}
