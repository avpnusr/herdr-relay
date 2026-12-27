// [lc90-t4] A pi extension that lets herdr-webui change the model of THIS running agent. It listens on a
// unix socket <links>/<16 hex of sha256(session \0 pane)>.sock (dir 0700, socket 0600) and speaks
// src/shared/modellink.ts. Only in the interactive TUI of a herdr pane: subagent children inherit the pane's
// env and must not take the socket. The model is looked up exactly, never persisted as the default, and
// nothing is thrown into pi. Installed by deploy/quota-guard/install.sh.
// [w8869] It also reports the model it is set to as herdr pane tokens (HERDR_SOCKET_PATH), so the app knows it
// before any reply and without asking; that does not need the switch socket.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { isAbsolute, join } from "node:path";
import { LINK_MESSAGE_MAX, LINK_REQUEST_MAX, parseLinkRequest, REPORT_KEYS, REPORT_MODEL_MAX } from "../../src/shared/modellink.ts";
import type { LinkFailCode, LinkMember, LinkRef, LinkRequest } from "../../src/shared/modellink.ts";
import { PATHS } from "./paths.ts";

export interface RegisterOpts {
  paths: { readonly links: string } | undefined;
  env?: Record<string, string | undefined>;
  idleMs?: number;
}

const CONNECTIONS_MAX = 4;
const IDLE_MS = 10_000;
const REPORT_SOURCE = "herdr-relay:model";
const REPORT_TIMEOUT_MS = 500;
const REPORT_RETRY_MS = 1500;
const REPORT_QUIT_MS = 400; // the whole wait at quit stays under 500 ms
const VIRTUAL_API = "pi-virtual"; // pi's api id of a virtual model (a router): replies name the model it picked
const ENTRY = "herdr-model-switch";
// the same rules as src/server/ids.ts
const SESSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PANE_RE = /^w[0-9A-Z]+:p[0-9A-Z]+$/;
// the same rules as THREAD_PROVIDER_RE and TEAM_MODEL_RE (pinned by a test): the installed copy has only modellink.ts
export const REPORT_PROVIDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
export const REPORT_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,100}$/;

// shortcut: a unix socket path over ~107 bytes (a very long HOME) does not listen, so the agent reads as not
// loaded; move the directory under XDG_RUNTIME_DIR if that ever happens
export const linkPath = (dir: string, session: string, pane: string): string =>
  join(dir, `${createHash("sha256").update(`${session}\0${pane}`).digest("hex").slice(0, 16)}.sock`);

const refOf = (m: any): LinkRef | null => (m ? { provider: m.provider, model: m.id } : null);
const same = (a: LinkRef | null, b: LinkRef): boolean => a !== null && a.provider === b.provider && a.model === b.model;

/** One request line to herdr; true once anything comes back (the answer is not read). `keep`: hold the process for it. */
const sendLine = (path: string, line: string, ms: number, keep: boolean): Promise<boolean> => new Promise((done) => {
  try {
    const c = createConnection(path);
    const finish = (ok: boolean): void => { clearTimeout(t); c.destroy(); done(ok); };
    const t = setTimeout(finish, ms, false);
    if (!keep) { t.unref(); c.unref(); }
    c.on("error", () => finish(false));
    c.on("end", () => finish(false));
    c.on("data", () => finish(true));
    c.write(line);
  } catch { done(false); }
});

/** Is something listening on this socket file? Only a refused connection proves it is stale. */
const stale = (path: string): Promise<boolean> => new Promise((done) => {
  const c = createConnection(path);
  c.once("connect", () => { c.destroy(); done(false); });
  c.once("error", (e: NodeJS.ErrnoException) => done(e.code === "ECONNREFUSED"));
});

export function register(pi: any, o: RegisterOpts): void {
  if (o.paths === undefined) return;
  const dir = o.paths.links;
  const env = o.env ?? process.env;
  const idleMs = o.idleMs ?? IDLE_MS;

  let ctx: any;
  let epoch = 0;
  let link = "";
  let server: Server | undefined;
  const conns = new Set<Socket>();
  let pending: { id: string; from: LinkRef; to: LinkRef; conn: Socket } | undefined;
  let redo: LinkRef | undefined; // switched during a run: set again once it has ended
  let applying = false;
  let member: LinkMember | undefined;
  const MEMBER_KEY_RE = /^[a-z][a-z0-9]{0,19}$/;
  try {
    pi.events?.on?.("herdr:member", (d: unknown) => {
      if (d === null || typeof d !== "object" || Array.isArray(d)) return;
      const r = d as Record<string, unknown>;
      const { key, promptRev, rosterRev, applied } = r;
      if (typeof key !== "string" || !MEMBER_KEY_RE.test(key)) return;
      if (typeof promptRev !== "number" || !Number.isSafeInteger(promptRev) || promptRev < 0 || promptRev > 1e12) return;
      if (typeof rosterRev !== "number" || !Number.isSafeInteger(rosterRev) || rosterRev < 0 || rosterRev > 1e12) return;
      if (typeof applied !== "boolean") return;
      member = { key, promptRev, rosterRev, applied };
    });
  } catch { /* no event bus: member stays absent */ }

  // [w8869] pane tokens: provider, model id, and a hash of the session herdr-agent-state reports for this pane, so
  // the server shows them only for that session. No model, a virtual one or an id herdr would cut: all three are cleared.
  let seq = Date.now() * 1000; // herdr drops a report that is not newer than the last one of this source
  const report = async (clear: boolean): Promise<void> => {
    try {
      const { HERDR_ENV: inHerdr, HERDR_SOCKET_PATH: path, HERDR_PANE_ID: pane } = env;
      if (ctx.mode !== "tui" || inHerdr !== "1" || !path || !isAbsolute(path) || !pane || !PANE_RE.test(pane)) return;
      const tokens: Record<string, string | null> = { [REPORT_KEYS.provider]: null, [REPORT_KEYS.model]: null, [REPORT_KEYS.session]: null };
      if (!clear) {
        const provider = ctx.model?.provider;
        const model = ctx.model?.id;
        const file = ctx.sessionManager.getSessionFile();
        const session = typeof file === "string" && isAbsolute(file) ? file : ctx.sessionManager.getSessionId();
        if (ctx.model?.api !== VIRTUAL_API && typeof provider === "string" && REPORT_PROVIDER_RE.test(provider) && typeof model === "string"
          && model.length <= REPORT_MODEL_MAX && REPORT_MODEL_RE.test(model) && typeof session === "string" && session !== "") {
          tokens[REPORT_KEYS.provider] = provider;
          tokens[REPORT_KEYS.model] = model;
          tokens[REPORT_KEYS.session] = createHash("sha256").update(session).digest("hex").slice(0, 16);
        }
      }
      const line = `${JSON.stringify({ id: REPORT_SOURCE, method: "pane.report_metadata", params: { pane_id: pane, source: REPORT_SOURCE, seq: ++seq, tokens } })}\n`;
      if (clear) await sendLine(path, line, REPORT_QUIT_MS, true);
      else if (!await sendLine(path, line, REPORT_TIMEOUT_MS, false)) await sendLine(path, line, REPORT_RETRY_MS, false);
    } catch { /* reporting is optional: pi goes on */ }
  };

  const send = (conn: Socket, message: unknown): void => {
    if (conn.destroyed) return;
    if (conn.writableLength > LINK_MESSAGE_MAX) { conn.destroy(); return; } // the reader stopped reading
    conn.write(`${JSON.stringify(message)}\n`);
    conn.setTimeout(idleMs);
  };
  const fail = (conn: Socket, id: string, code: LinkFailCode): void => send(conn, { t: "failed", id, code, current: refOf(ctx.model) });
  const dropPending = (code: LinkFailCode): void => {
    const p = pending;
    pending = undefined;
    if (p) fail(p.conn, p.id, code);
  };

  const apply = async (conn: Socket, id: string, from: LinkRef, to: LinkRef): Promise<void> => {
    applying = true;
    try {
      if (!same(refOf(ctx.model), from)) return fail(conn, id, "changed");
      const model = ctx.modelRegistry.find(to.provider, to.model);
      if (!model) return fail(conn, id, "unknown");
      const during = !ctx.isIdle();
      if (await pi.setModel(model) !== true) return fail(conn, id, "no_auth");
      if (!same(refOf(ctx.model), to)) return fail(conn, id, "failed");
      pi.appendEntry(ENTRY, { provider: to.provider, model: to.model });
      if (during) redo = to;
      send(conn, { t: "applied", id, current: to, thinking: pi.getThinkingLevel() });
    } catch {
      fail(conn, id, "failed"); // no error text: it may hold anything
    } finally {
      applying = false;
    }
  };

  const applyPending = async (): Promise<void> => {
    const p = pending;
    pending = undefined;
    if (p) await apply(p.conn, p.id, p.from, p.to);
  };

  /** The model list of THIS agent: whitelisted fields only, cut so the answer stays under the limit. */
  const state = (): unknown => {
    const registry = ctx.modelRegistry;
    const name = (p: string): string => String(registry.getProviderDisplayName?.(p) ?? p);
    const rows = registry.getAvailable().map((m: any) => ({
      p: String(m.provider), id: String(m.id), name: String(m.name ?? m.id),
      ...(Number.isInteger(m.contextWindow) && m.contextWindow > 0 ? { ctx: m.contextWindow } : {}),
      ...(m.reasoning === true ? { reasoning: true } : {}),
      ...(m.input?.includes("image") ? { image: true } : {}),
    }));
    const providersOf = (list: any[]) => {
      const n = new Map<string, number>();
      for (const r of list) n.set(r.p, (n.get(r.p) ?? 0) + 1);
      return [...n].map(([p, count]) => ({ p, name: name(p), n: count }));
    };
    const usage = ctx.getContextUsage?.();
    const head = {
      t: "state", link, session: ctx.sessionManager.getSessionFile() ?? null, current: refOf(ctx.model),
      thinking: pi.getThinkingLevel(), busy: !ctx.isIdle(), tokens: Number.isInteger(usage?.tokens) ? usage.tokens : null,
      ...(pending ? { pending: { id: pending.id, to: pending.to, when: "settled" } } : {}),
      ...(member ? { member } : {}),
    };
    let left = LINK_MESSAGE_MAX - Buffer.byteLength(JSON.stringify({ ...head, providers: providersOf(rows), models: [] })) - 64;
    let kept = 0;
    while (kept < rows.length && (left -= Buffer.byteLength(JSON.stringify(rows[kept])) + 1) >= 0) kept++;
    const models = rows.slice(0, kept);
    return { ...head, providers: providersOf(models), models, ...(kept < rows.length ? { dropped: rows.length - kept } : {}) };
  };

  const handle = async (conn: Socket, req: LinkRequest): Promise<void> => {
    if (req.t === "get") return send(conn, state());
    if (req.link !== link) return fail(conn, req.id, "changed");
    if (req.t === "cancel") {
      if (pending?.id !== req.id) return fail(conn, req.id, "changed");
      if (pending.conn !== conn) fail(conn, req.id, "cancelled");
      return dropPending("cancelled");
    }
    if (applying || !same(refOf(ctx.model), req.from)) return fail(conn, req.id, "changed");
    if (!ctx.modelRegistry.find(req.to.provider, req.to.model)) return fail(conn, req.id, "unknown");
    dropPending("replaced");
    if (req.when === "settled" && !ctx.isIdle()) {
      pending = { id: req.id, from: req.from, to: req.to, conn };
      return send(conn, { t: "pending", id: req.id });
    }
    await apply(conn, req.id, req.from, req.to);
  };

  const connection = (conn: Socket): void => {
    conns.add(conn);
    conn.unref();
    conn.setTimeout(idleMs);
    conn.on("timeout", () => { if (pending?.conn !== conn) conn.destroy(); });
    conn.on("error", () => {});
    conn.on("close", () => {
      conns.delete(conn);
      if (pending?.conn === conn) pending = undefined; // never a switch nobody can see
    });
    let buf = Buffer.alloc(0);
    conn.on("data", (data: Buffer) => {
      buf = Buffer.concat([buf, data]);
      for (let end = buf.indexOf(10); end >= 0 && !conn.destroyed; end = buf.indexOf(10)) {
        const req = end <= LINK_REQUEST_MAX ? parseLinkRequest(buf.toString("utf8", 0, end)) : undefined;
        buf = buf.subarray(end + 1);
        if (req === undefined) { conn.destroy(); return; }
        handle(conn, req).catch(() => conn.destroy());
      }
      if (buf.length > LINK_REQUEST_MAX) conn.destroy();
    });
  };

  const close = (): void => {
    epoch++;
    pending = undefined;
    redo = undefined;
    for (const c of conns) c.destroy();
    server?.close(); // also unlinks the socket
    server = undefined;
  };

  const listen = async (session: string, pane: string): Promise<void> => {
    const mine = epoch;
    const uid = process.getuid?.();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const d = lstatSync(dir);
    if (!d.isDirectory() || d.uid !== uid || (d.mode & 0o077) !== 0) return;
    const path = linkPath(dir, session, pane);
    const old = lstatSync(path, { throwIfNoEntry: false });
    if (old) {
      if (!old.isSocket() || old.uid !== uid || !(await stale(path)) || mine !== epoch) return;
      unlinkSync(path);
    }
    const s = createServer(connection);
    s.maxConnections = CONNECTIONS_MAX;
    s.unref();
    s.on("error", () => {});
    await new Promise<void>((done) => {
      s.once("error", () => done());
      s.listen(path, done);
    });
    if (!s.listening) return;
    if (mine !== epoch) { s.close(); return; }
    server = s;
    chmodSync(path, 0o600);
  };

  /** Every handler: keep the newest context, never throw into pi. */
  const on = (event: string, fn: (e: any) => unknown): void => pi.on(event, async (e: unknown, c: unknown) => {
    try {
      ctx = c;
      await fn(e);
    } catch { /* model switching is optional: pi goes on */ }
  });

  on("session_start", async () => {
    close();
    member = undefined;
    void report(false); // first, and not awaited: the socket below may be refused
    const { HERDR_SESSION: session, HERDR_PANE_ID: pane } = env;
    if (ctx.mode !== "tui" || !session || !SESSION_RE.test(session) || session.includes("..") || !pane || !PANE_RE.test(pane)) return;
    link = randomBytes(16).toString("hex");
    await listen(session, pane);
  });
  on("session_shutdown", async (e) => {
    close();
    if (e?.reason === "quit") await report(true); // other reasons: the next session_start overwrites
  });
  on("model_select", () => {
    void report(false);
    dropPending("changed"); // ours never runs with a request pending
  });
  on("agent_start", () => { void report(false); }); // repairs a lost report; an unchanged one raises no event
  on("agent_settled", async () => {
    // a switch during the last answer of a run is lost on resume (pi writes model_change BEFORE that answer):
    // set the same model again, which writes it after the answer, and keep the thinking level as it is
    const again = redo;
    redo = undefined;
    if (!applying && again && same(refOf(ctx.model), again)) {
      applying = true; // a set now answers "changed": this repeat would undo it
      try {
        const level = pi.getThinkingLevel();
        await pi.setModel(ctx.model);
        if (pi.getThinkingLevel() !== level) pi.setThinkingLevel(level);
      } finally {
        applying = false;
      }
    }
    await applyPending();
  });
  // a manual /compact is "not idle" but ends without agent_settled; at session_compact pi is still busy,
  // one turn later it is not
  const compacted = (): void => {
    const mine = epoch;
    setImmediate(async () => {
      try {
        if (mine === epoch && ctx.isIdle()) await applyPending();
      } catch { /* as in on(): nothing is thrown into pi */ }
    });
  };
  on("session_compact", compacted);
  on("session_compact_failed", compacted);
}

export default function (pi: any): void {
  register(pi, { paths: PATHS });
}
