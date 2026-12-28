// Serves the built web client. The root is the only thing reachable: no dotfiles, no `..`, no symlink that leaves it.
// A render hook (settings panel spec) rewrites only the resolved index.html, reading the file per request.
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { realpath, stat } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, sep } from "node:path";

/** True when `path` is `root` itself or below it. */
const isUnder = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};

/** The real file inside `root` for a URL path (SPA fallback to index.html for extension-less misses), or the status to answer with. */
async function resolveStatic(root: string, urlPath: string): Promise<{ file: string; size: number; root: string } | 400 | 404> {
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath); } catch { return 400; }
  if (/[\0\\]/.test(decoded)) return 404;
  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((s) => s.startsWith("."))) return 404; // "..", dotfiles, .git
  let realRoot: string;
  try { realRoot = await realpath(root); } catch { return 404; }

  const lookup = async (path: string): Promise<{ file: string; size: number } | "escape" | undefined> => {
    try {
      const real = await realpath(path);
      if (!isUnder(realRoot, real)) return "escape"; // a symlink pointing out
      const st = await stat(real);
      return st.isFile() ? { file: real, size: st.size } : undefined;
    } catch { return undefined; }
  };
  const hit = await lookup(join(realRoot, ...segments));
  if (hit === "escape") return 404;
  if (hit) return { ...hit, root: realRoot };
  if (extname(segments.at(-1) ?? "") !== "") return 404; // a missing asset is not the SPA
  const index = await lookup(join(realRoot, "index.html"));
  return index && index !== "escape" ? { ...index, root: realRoot } : 404;
}

/** Answers 200 itself; returns the status for the caller to send otherwise. `render` applies to index.html only. */
export async function serveStatic(root: string, urlPath: string, headOnly: boolean, res: ServerResponse, render?: (html: string) => string | undefined): Promise<400 | 404 | undefined> {
  const r = await resolveStatic(root, urlPath);
  if (typeof r === "number") return r;
  if (render !== undefined && r.file === join(r.root, "index.html")) { // the ROOT index, by identity: a nested or symlinked index is never rendered
    let out: string | undefined;
    try {
      out = render(await readFile(r.file, "utf8")); // per request: a rebuild is picked up without a restart
    } catch {
      out = undefined; // raced away: fall through to the stream path, which reports it
    }
    if (out !== undefined) {
      const body = Buffer.from(out, "utf8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
      if (headOnly) return void res.end();
      return void res.end(body);
    }
    // no anchor (an odd build): the file is served unchanged; the render fn logs the warning
  }
  res.writeHead(200, { "Content-Type": MIME[extname(r.file).toLowerCase()] ?? "application/octet-stream", "Content-Length": r.size, "Cache-Control": "no-cache" });
  if (headOnly) return void res.end();
  const sock = res.req?.socket;
  if (sock?.destroyed) return; // [af2-edge-r sec P1-1] the peer is gone before the file was opened
  const stream = createReadStream(r.file);
  const onSocketClose = () => stream.destroy();
  sock?.setMaxListeners(0); // [af2-host P2-2] many pipelined requests share the socket: no listener-limit warning
  sock?.once("close", onSocketClose); // res "close" alone can lag behind a reset or a pipelined abort
  stream.once("close", () => sock?.off("close", onSocketClose)); // no listener stays on a keep-alive socket
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy()); // an aborted download must not leave the fd open
  stream.pipe(res);
}
