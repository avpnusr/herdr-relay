// [lc94-p7] Personal template store: templates.json (v1) under the injected file path.
// Served on disk: 0700 dir (ensureIdeasDir), 0600 file, O_NOFOLLOW bounded reads, atomic
// rename writes with fsync (writePrivateFile). Every read is fresh from disk, so a corrupt
// file is recognised and NEVER overwritten: every write answers the fixed code "corrupt".
// Logs carry only fixed events and reasons, never a template name or role text.
import { closeSync, fstatSync, openSync, readSync, constants as fsConst } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ensureIdeasDir, ideasDir } from "./ideasfile.ts";
import { writePrivateFile } from "./privatefile.ts";
import { TEMPLATE_ID_RE } from "../shared/members.ts";
import {
  TEMPLATES_FILE_MAX_BYTES, TEMPLATES_MAX, parseTemplateInput, parseTemplatesFile, templateListEntry,
  type PersonalTemplate, type TemplateListEntry,
} from "../shared/templates.ts";

export type TemplateStoreCode = "bad" | "full" | "changed" | "gone" | "corrupt" | "failed";

/** The one derivation of templates.json: <home>/.local/share/herdr-webui/templates.json (data root). */
export const templatesFileFor = (home: string): string => join(dirname(ideasDir(home)), "templates.json");
export type TemplateLoadResult =
  | { ok: true; templates: readonly PersonalTemplate[] }
  | { ok: false; code: "corrupt" | "failed" };
export type TemplateListResult =
  | { ok: true; templates: readonly TemplateListEntry[] }
  | { ok: false; code: "corrupt" | "failed" };
export type TemplateSaveResult =
  | { ok: true; template: TemplateListEntry }
  | { ok: false; code: TemplateStoreCode };
export type TemplateDeleteResult = "ok" | TemplateStoreCode;
export type LogFn = (event: string, fields: Record<string, string | number>) => void;

export interface TemplateStore {
  /** All saved templates with their role text; corrupt/failed refuses (never an empty ok list). */
  load(): TemplateLoadResult;
  /** All saved templates without role text, in file order. */
  list(): TemplateListResult;
  /** One template's role text, or undefined when absent/invalid/corrupt. */
  getText(id: string): string | undefined;
  /** Create when no id is given; update needs the stored id and its current rev. */
  save(input: unknown, o?: { id?: string; rev?: number }): TemplateSaveResult;
  /** Delete by id and current rev. */
  delete(id: string, rev: number): TemplateDeleteResult;
}

export function createTemplateStore(o: {
  file: string;
  now?: () => number;
  log?: LogFn;
  /** test seam: the next raw id candidate ("t" + 8 hex by default) */
  rand?: () => string;
}): TemplateStore {
  const file = o.file;
  const dir = dirname(file);
  const base = basename(file);
  const now = o.now ?? Date.now;
  const log: LogFn = o.log ?? (() => {});
  const ownUid = process.getuid?.() ?? 0;

  const hex8 = (): string => {
    const b = new Uint8Array(4);
    globalThis.crypto.getRandomValues(b);
    return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  };
  const rand = o.rand ?? (() => `t${hex8()}`);

  const readFailedLogged = new Set<string>(); // [lc94-p5b A] once per reason, no flood on polls
  const failedRead = (reason: "corrupt" | "failed"): { ok: false; code: "corrupt" | "failed" } => {
    if (!readFailedLogged.has(reason)) {
      readFailedLogged.add(reason);
      log("templates_read_failed", { reason, at: now() });
    }
    return { ok: false, code: reason };
  };

  /** Read and parse the whole file. Missing = empty; any bad file state = corrupt (never overwritten). */
  const readAll = (): TemplateLoadResult => {
    let fd: number | undefined;
    try {
      try {
        fd = openSync(file, fsConst.O_RDONLY | fsConst.O_NOFOLLOW | fsConst.O_NONBLOCK);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return { ok: true, templates: [] };
        return failedRead(code === "ELOOP" ? "corrupt" : "failed");
      }
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== ownUid || (st.mode & 0o077) !== 0 || st.size > TEMPLATES_FILE_MAX_BYTES) {
        return failedRead("corrupt");
      }
      const buf = Buffer.alloc(st.size);
      let off = 0;
      while (off < st.size) {
        const n = readSync(fd, buf, off, st.size - off, off);
        if (n <= 0) break;
        off += n;
      }
      // damaged bytes must not decode to U+FFFD: the next save would make the damage permanent
      let decoded: string;
      try {
        decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, off));
      } catch {
        return failedRead("corrupt");
      }
      const parsed = parseTemplatesFile(decoded);
      if (parsed === undefined) return failedRead("corrupt");
      return { ok: true, templates: [...parsed.templates] };
    } catch {
      return failedRead("failed");
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* already closed */ }
      }
    }
  };

  const writeJson = (json: string): "ok" | "failed" => {
    if (ensureIdeasDir(dir, ownUid) !== "ok") {
      log("templates_write_failed", { reason: "dir", at: now() });
      return "failed";
    }
    try {
      writePrivateFile(dir, base, json);
      return "ok";
    } catch {
      log("templates_write_failed", { reason: "write", at: now() });
      return "failed";
    }
  };

  const nextId = (used: readonly string[]): string | undefined => {
    const taken = new Set(used);
    for (let n = 0; n < 1000; n++) {
      const id = rand();
      if (typeof id === "string" && TEMPLATE_ID_RE.test(id) && !taken.has(id)) return id;
    }
    return undefined;
  };

  return {
    load(): TemplateLoadResult {
      const r = readAll();
      return r.ok ? { ok: true, templates: [...r.templates] } : r;
    },

    list(): TemplateListResult {
      const r = readAll();
      return r.ok ? { ok: true, templates: r.templates.map(templateListEntry) } : r;
    },

    getText(id: string): string | undefined {
      if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id)) return undefined;
      const r = readAll();
      if (!r.ok) return undefined;
      return r.templates.find((t) => t.id === id)?.text;
    },

    save(input: unknown, opts?: { id?: string; rev?: number }): TemplateSaveResult {
      const fields = parseTemplateInput(input);
      if (fields === undefined) return { ok: false, code: "bad" };
      const id = opts?.id;
      const rev = opts?.rev;
      if (id !== undefined) {
        if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id)) return { ok: false, code: "bad" };
        if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 1) return { ok: false, code: "bad" };
      } else if (rev !== undefined) {
        return { ok: false, code: "bad" };
      }
      const cur = readAll();
      if (!cur.ok) return { ok: false, code: cur.code };
      let next: PersonalTemplate[];
      let saved: PersonalTemplate;
      if (id === undefined) {
        if (cur.templates.length >= TEMPLATES_MAX) return { ok: false, code: "full" };
        const freshId = nextId(cur.templates.map((t) => t.id));
        if (freshId === undefined) return { ok: false, code: "failed" };
        saved = { id: freshId, ...fields, rev: 1 };
        next = [...cur.templates, saved];
      } else {
        const idx = cur.templates.findIndex((t) => t.id === id);
        if (idx < 0) return { ok: false, code: "gone" };
        const old = cur.templates[idx]!;
        if (old.rev !== rev) return { ok: false, code: "changed" };
        saved = { id, ...fields, rev: old.rev + 1 };
        next = cur.templates.slice();
        next[idx] = saved;
      }
      const json = `${JSON.stringify({ v: 1, templates: next })}\n`;
      if (Buffer.byteLength(json, "utf8") > TEMPLATES_FILE_MAX_BYTES) return { ok: false, code: "full" };
      if (writeJson(json) !== "ok") return { ok: false, code: "failed" };
      return { ok: true, template: templateListEntry(saved) };
    },

    delete(id: string, rev: number): TemplateDeleteResult {
      if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id)) return "bad";
      if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 1) return "bad";
      const cur = readAll();
      if (!cur.ok) return cur.code;
      const idx = cur.templates.findIndex((t) => t.id === id);
      if (idx < 0) return "gone";
      if (cur.templates[idx]!.rev !== rev) return "changed";
      const next = cur.templates.filter((_, i) => i !== idx);
      const json = `${JSON.stringify({ v: 1, templates: next })}\n`;
      if (writeJson(json) !== "ok") return "failed";
      return "ok";
    },
  };
}
