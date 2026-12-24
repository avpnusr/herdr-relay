// [lc94-p7w] Templates over the websocket, server side. Built-in specialists are read ONLY right
// after checkTeamTrust passed (r1 #5); when untrusted they are empty with a fixed reason and
// personal templates still work. templates.state carries no role texts. save/delete results use a
// closed code list, op ids are bound to type+body hash (B15), and audits carry id + result only.
import { createHash } from "node:crypto";
import type { Audit } from "./audit.ts";
import type { Config } from "./config.ts";
import { readSpecialists, type SpecialistModel } from "./specialists.ts";
import { createTemplateStore } from "./templatestore.ts";
import { checkTeamTrust, type TrustFs } from "./teamtrust.ts";
import { TEMPLATE_ID_RE, isValidThinking } from "../shared/members.ts";
import {
  builtinListEntry, parseTemplateInput,
  type BuiltinEntry, type BuiltinListEntry, type TemplateBuiltinWhy, type TemplateCode,
  type TemplateFields, type TemplateListEntry, type TemplatePersonalWhy, type TemplatesState,
} from "../shared/templates.ts";

export const TEMPLATE_OPS_MAX = 256;
export const TEMPLATE_OP_TTL_MS = 10 * 60 * 1000;
const OP_RE = /^[0-9a-f]{16}$/;

export interface TemplateCatalogRole {
  readonly key: string;
  readonly model: string;
  readonly thinking: string;
}
export interface TemplateSaveInput {
  op: string;
  id?: string;
  rev?: number;
  template: unknown;
}
export interface TemplateResultBody {
  op?: string;
  ok: boolean;
  id?: string;
  rev?: number;
  code?: TemplateCode;
}
export type TemplateTextResult = { ok: true; text: string } | { ok: false; code: TemplateCode };

export interface TemplatesService {
  /** Current built-ins + personal lists without texts. Never throws. */
  state(): Promise<TemplatesState>;
  /** One template's role text: a trusted built-in first, else a personal template. */
  text(id: string): Promise<TemplateTextResult>;
  /** Create (no id/rev) or update (both id and rev). Synchronous store write + async state push. */
  save(input: TemplateSaveInput): TemplateResultBody;
  /** Delete by id and current rev. */
  delete(input: { id: string; rev: number }): TemplateResultBody;
  /** Subscribe to templates.state: an initial state, then one push per save/delete change. */
  subscribe(fn: (s: TemplatesState) => void): () => void;
}

export interface TemplatesServiceDeps {
  /** templates.json path (production: templatesFileFor(home)). */
  file: string;
  cfg: Pick<Config, "teamSetupDir" | "sessionPath">;
  /** the script catalogue table (built-in model/thinking defaults), at most one call per read. */
  catalog: () => Promise<readonly TemplateCatalogRole[] | null>;
  uid?: number;
  fs?: TrustFs;
  audit?: Audit;
  now?: () => number;
  rand?: () => string;
}

const hashSave = (id: string | undefined, rev: number | undefined, t: TemplateFields): string => {
  const vals = [id ?? null, rev ?? null, t.name, t.avatar, t.role, t.description ?? null, t.text, t.model, t.thinking, t.access];
  return createHash("sha256").update(JSON.stringify(vals)).digest("hex");
};
const strId = (id: unknown): string | undefined =>
  typeof id === "string" && TEMPLATE_ID_RE.test(id) ? id : undefined;

export function createTemplateService(d: TemplatesServiceDeps): TemplatesService {
  const now = d.now ?? Date.now;
  const uid = d.uid ?? (process.getuid?.() ?? 0);
  const pathDirs = (d.cfg.sessionPath ?? "").split(":").filter((x) => x !== "");
  const setupDir = typeof d.cfg.teamSetupDir === "string" && d.cfg.teamSetupDir !== "" ? d.cfg.teamSetupDir : undefined;
  const audit = d.audit;
  const store = createTemplateStore({
    file: d.file, now,
    log: (event, fields) => { try { audit?.log(event, fields); } catch { /* never fatal */ } },
    ...(d.rand !== undefined ? { rand: d.rand } : {}),
  });

  const auditLine = (event: string, id: unknown, result: string): void => {
    const safe = strId(id) ?? "-";
    try { audit?.log(event, { id: safe, result }); } catch { /* never fatal */ }
  };

  const loadBuiltins = async (needModels = true): Promise<{ entries: BuiltinEntry[]; why?: TemplateBuiltinWhy }> => {
    if (setupDir === undefined) return { entries: [], why: "off" };
    let trust: Awaited<ReturnType<typeof checkTeamTrust>>;
    try {
      trust = await checkTeamTrust({
        dir: setupDir, pathDirs, uid,
        ...(d.fs !== undefined ? { fs: d.fs } : {}),
      });
    } catch {
      return { entries: [], why: "dir" };
    }
    if (!trust.ok) return { entries: [], why: trust.reason };
    // ONLY now, right after checkTeamTrust passed (r1 #5), read specialists.json/personas.
    let cat: readonly TemplateCatalogRole[] | null = null;
    if (needModels) {
      try { cat = await d.catalog(); } catch { cat = null; }
    }
    const models: Record<string, SpecialistModel> = Object.create(null) as Record<string, SpecialistModel>;
    for (const r of cat ?? []) {
      if (typeof r !== "object" || r === null) continue;
      if (typeof r.key === "string" && typeof r.model === "string" && isValidThinking(r.thinking)) {
        models[r.key] = { model: r.model, thinking: r.thinking };
      }
    }
    try {
      const entries = readSpecialists({ dir: setupDir, uid, models });
      // [lc94-p5b C] trusted but zero built-ins: the list itself is the reason
      return entries.length === 0 ? { entries: [], why: "list" } : { entries };
    } catch {
      return { entries: [], why: "list" };
    }
  };

  const readPersonal = (): { personal: TemplateListEntry[]; why?: TemplatePersonalWhy } => {
    try {
      const r = store.list();
      if (r.ok) return { personal: [...r.templates] };
      return { personal: [], why: r.code === "corrupt" ? "corrupt" : "failed" };
    } catch {
      return { personal: [], why: "failed" };
    }
  };

  const state = async (): Promise<TemplatesState> => {
    try {
      const b = await loadBuiltins();
      const p = readPersonal();
      return {
        t: "templates.state",
        builtins: b.entries.map(builtinListEntry),
        personal: p.personal,
        ...(b.why !== undefined ? { builtinsWhy: b.why } : {}),
        ...(p.why !== undefined ? { personalWhy: p.why } : {}),
      };
    } catch {
      // loadBuiltins/readPersonal never throw; this is only a belt-and-braces safe answer.
      return { t: "templates.state", builtins: [], personal: [], builtinsWhy: "dir", personalWhy: "failed" };
    }
  };

  const subs = new Set<(s: TemplatesState) => void>();
  let pushChain: Promise<void> = Promise.resolve(); // initial subscribe states only
  let pushing = false;
  let dirty = false;
  // [lc94-p5b A] pushes coalesce: at most one runs and at most ONE more stays pending.
  const pushAll = (): void => {
    if (subs.size === 0) return;
    if (pushing) { dirty = true; return; }
    pushing = true;
    void (async () => {
      do {
        dirty = false;
        if (subs.size === 0) break;
        let s: TemplatesState;
        try { s = await state(); } catch { break; }
        for (const fn of [...subs]) {
          try { fn(s); } catch { /* ignore */ }
        }
      } while (dirty);
    })().finally(() => {
      pushing = false;
      if (dirty) pushAll();
    });
  };
  const subscribe = (fn: (s: TemplatesState) => void): (() => void) => {
    subs.add(fn);
    let live = true;
    pushChain = pushChain.then(async () => {
      if (!live) return;
      let s: TemplatesState;
      try { s = await state(); } catch { return; }
      if (!live) return;
      try { fn(s); } catch { /* ignore */ }
    }).catch(() => {});
    return () => {
      live = false;
      subs.delete(fn);
    };
  };

  const text = async (id: string): Promise<TemplateTextResult> => {
    if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id)) return { ok: false, code: "bad" };
    // [lc94-p5b D] personal templates first and synchronously: never wait for the model catalogue.
    let loaded: ReturnType<typeof store.load>;
    try { loaded = store.load(); } catch { loaded = { ok: false, code: "failed" }; }
    if (loaded.ok) {
      const own = loaded.templates.find((x) => x.id === id);
      if (own !== undefined) return { ok: true, text: own.text };
    }
    // [lc94-p5c r8-5] a built-in's text needs no catalogue model/thinking: never wait for it
    const b = await loadBuiltins(false);
    const hit = b.entries.find((e) => e.id === id);
    if (hit !== undefined) return { ok: true, text: hit.text };
    if (!loaded.ok) return { ok: false, code: loaded.code };
    // [lc94-p5b C] built-ins unavailable and no personal match: off, not gone
    if (b.why !== undefined) return { ok: false, code: "off" };
    return { ok: false, code: "gone" };
  };

  type SaveOp = { type: "template.save"; hash: string; result: TemplateResultBody; at: number };
  const ops = new Map<string, SaveOp>();

  const save = (input: TemplateSaveInput): TemplateResultBody => {
    const op = input?.op;
    const template = parseTemplateInput(input?.template);
    const id = input?.id;
    const rev = input?.rev;
    const opOk = typeof op === "string" && OP_RE.test(op);
    const shapeOk = template !== undefined && (id === undefined
      ? rev === undefined
      : typeof id === "string" && TEMPLATE_ID_RE.test(id) && typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 1);
    if (!opOk || !shapeOk) {
      const safeId = strId(id);
      return { ...(typeof op === "string" ? { op } : {}), ok: false, ...(safeId !== undefined ? { id: safeId } : {}), code: "bad" };
    }
    const t = now();
    for (const [k, rec] of ops) if (t - rec.at >= TEMPLATE_OP_TTL_MS) ops.delete(k);
    const hash = hashSave(id, rev, template);
    const seen = ops.get(op);
    if (seen !== undefined) {
      if (seen.type !== "template.save" || seen.hash !== hash) return { op, ok: false, code: "changed" };
      return { ...seen.result };
    }
    if (ops.size >= TEMPLATE_OPS_MAX) {
      const oldest = [...ops.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest !== undefined) ops.delete(oldest[0]);
    }
    let res: TemplateResultBody;
    try {
      const r = id === undefined ? store.save(template) : store.save(template, { id, rev });
      if (r.ok) res = { op, ok: true, id: r.template.id, rev: r.template.rev };
      else res = { op, ok: false, ...(id !== undefined ? { id } : {}), code: r.code };
    } catch {
      res = { op, ok: false, ...(id !== undefined ? { id } : {}), code: "failed" };
    }
    ops.set(op, { type: "template.save", hash, result: { ...res }, at: t });
    auditLine("template_save", res.id ?? id, res.ok ? "ok" : (res.code ?? "failed"));
    if (res.ok) pushAll();
    return { ...res };
  };

  const del = (input: { id: string; rev: number }): TemplateResultBody => {
    const id = input?.id;
    const rev = input?.rev;
    if (typeof id !== "string" || !TEMPLATE_ID_RE.test(id) || typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 1) {
      const safeId = strId(id);
      return { ...(safeId !== undefined ? { id: safeId } : {}), ok: false, code: "bad" };
    }
    let code: string;
    try { code = store.delete(id, rev); } catch { code = "failed"; }
    if (code === "ok") {
      auditLine("template_delete", id, "ok");
      pushAll();
      return { id, ok: true };
    }
    auditLine("template_delete", id, code);
    return { id, ok: false, code: code as TemplateCode };
  };

  return { state, text, save, delete: del, subscribe };
}
