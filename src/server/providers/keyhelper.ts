// [lc130-p3] The stdin helper: imports the checked pi package and calls pi's own
// ModelRuntime.login(id, "api_key", interaction) / logout(id). The key arrives only on stdin
// and is returned only from interaction.prompt; it is never printed, logged, put in argv/env or
// written by Relay. Refusals are a single fixed word on stdout; stderr is discarded by the parent.
import { pathToFileURL } from "node:url";
import { realKeyFs, inspectAuth } from "./keylogin.ts";
import { isProviderKey, type CredentialEntry } from "./credentials.ts";
import { PROVIDER_KEY_MAX } from "../../shared/providers.ts";

type HelperWord = "ok" | "bad_key" | "exists" | "changed" | "unknown_provider" | "locked" | "more_prompts" | "auth_broken" | "auth_open" | "auth_unsafe" | "unsure" | "failed";
class KeyRefusal extends Error {
  word: HelperWord;
  constructor(word: HelperWord) { super(word); this.name = "KeyRefusal"; this.word = word; }
}
const isWord = (v: unknown): v is HelperWord => typeof v === "string" && ["ok", "bad_key", "exists", "changed", "unknown_provider", "locked", "more_prompts", "auth_broken", "auth_open", "auth_unsafe", "unsure", "failed"].includes(v);
const emitAndExit = (word: HelperWord): void => {
  try {
    process.stdout.write(`${word}\n`, () => process.exit(0));
  } catch {
    process.exit(0);
  }
};

async function readKeyFromStdin(): Promise<string> {
  const max = PROVIDER_KEY_MAX + 1;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += b.length;
    if (total > max) { b.fill(0); throw new KeyRefusal("bad_key"); }
    chunks.push(b);
  }
  const buf = Buffer.concat(chunks);
  const key = buf.toString("utf8");
  buf.fill(0);
  if (!isProviderKey(key)) throw new KeyRefusal("bad_key");
  return key;
}

type Confirm = "ok" | "entry_missing" | "other_missing" | "unreadable";

async function confirmSaved(authFile: string, provider: string, key: string, pre: Record<string, CredentialEntry> | undefined): Promise<Confirm> {
  const a = await inspectAuth(authFile, { uid: process.getuid?.() ?? -1, fs: realKeyFs, retryMs: 100 });
  if (!a.ok) return "unreadable";
  const e = a.entries[provider];
  if (e === undefined || e.kind !== "key" || e.key !== key) return "entry_missing";
  if (pre !== undefined) {
    for (const [id, old] of Object.entries(pre)) {
      if (id === provider) continue;
      const cur = a.entries[id];
      if (cur === undefined || cur.kind !== old.kind) return "other_missing";
    }
  }
  return "ok";
}

async function confirmLoggedOut(authFile: string, provider: string, pre: Record<string, CredentialEntry>): Promise<boolean> {
  const a = await inspectAuth(authFile, { uid: process.getuid?.() ?? -1, fs: realKeyFs, retryMs: 100 });
  if (!a.ok) return false;
  if (a.entries[provider] !== undefined) return false;
  for (const [id, old] of Object.entries(pre)) {
    if (id === provider) continue;
    const cur = a.entries[id];
    if (cur === undefined || cur.kind !== old.kind) return false;
  }
  return true;
}

async function runLogin(provider: string, entry: string, authFile: string, modelsFile: string, storeFile: string, replaceKind: string, key: string): Promise<HelperWord> {
  const uid = process.getuid?.() ?? -1;
  let pre: Record<string, CredentialEntry> | undefined;
  let prompted = false;
  let aborted = false;
  const ac = new AbortController();
  const timer = setTimeout(() => { aborted = true; ac.abort(); }, 10_000);
  try {
    let mod: { ModelRuntime?: { create(o: Record<string, unknown>): Promise<{ login(id: string, type: string, interaction: unknown, options?: unknown): Promise<unknown> }> } };
    try { mod = await import(pathToFileURL(entry).href) as typeof mod; } catch { return "failed"; }
    if (typeof mod.ModelRuntime?.create !== "function") return "failed";
    const runtime = await mod.ModelRuntime.create({
      authPath: authFile, modelsPath: modelsFile, modelsStorePath: storeFile,
      allowModelNetwork: false, refreshOnCreate: false,
    });
    const interaction = {
      signal: ac.signal,
      prompt: async (p: { type?: string } | undefined) => {
        if (p?.type !== "secret" || prompted) throw new KeyRefusal("more_prompts");
        prompted = true;
        const a = await inspectAuth(authFile, { uid, fs: realKeyFs, retryMs: 100 });
        if (!a.ok) throw new KeyRefusal(a.reason);
        pre = a.entries;
        const existing = a.entries[provider];
        if (replaceKind === "none") {
          if (existing !== undefined) throw new KeyRefusal("exists");
        } else if (existing === undefined || existing.kind !== replaceKind) {
          // [lc130-s4c] the login is not the type the user agreed to replace.
          throw new KeyRefusal("changed");
        }
        return key;
      },
    };
    let error: unknown;
    let ok = false;
    try {
      await runtime.login(provider, "api_key", interaction);
      ok = true;
    } catch (e) { error = e; }
    clearTimeout(timer);
    if (error !== undefined) {
      if (error instanceof KeyRefusal) return error.word;
      const ew = (error as { word?: unknown } | null)?.word;
      if (isWord(ew)) return ew;
      const name = typeof (error as { name?: unknown } | null)?.name === "string" ? String((error as { name: string }).name) : "";
      const msg = typeof (error as { message?: unknown } | null)?.message === "string" ? String((error as { message: string }).message) : "";
      if (/Unknown provider/i.test(msg) || /does not support .*login/i.test(msg)) return "unknown_provider";
      if (prompted) {
        const cf = await confirmSaved(authFile, provider, key, pre);
        if (cf === "ok") return "ok";
        if (name === "AbortError" || ac.signal.aborted || aborted) return cf === "entry_missing" ? "locked" : "unsure";
        if (name === "CredentialSynchronizationError") return "unsure";
        if (cf === "entry_missing") return "failed";
        return "unsure";
      }
      return "failed";
    }
    if (!ok) return "failed";
    const cf = await confirmSaved(authFile, provider, key, pre);
    return cf === "ok" ? "ok" : "unsure";
  } finally {
    clearTimeout(timer);
  }
}

async function runLogout(provider: string, entry: string, authFile: string, modelsFile: string, storeFile: string): Promise<HelperWord> {
  const uid = process.getuid?.() ?? -1;
  const pre = await inspectAuth(authFile, { uid, fs: realKeyFs, retryMs: 100 });
  if (!pre.ok) return pre.reason;
  if (pre.entries[provider] === undefined) return "ok";
  let mod: { ModelRuntime?: { create(o: Record<string, unknown>): Promise<{ logout(id: string, options?: unknown): Promise<void> }> } };
  try { mod = await import(pathToFileURL(entry).href) as typeof mod; } catch { return "failed"; }
  if (typeof mod.ModelRuntime?.create !== "function") return "failed";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 10_000);
  try {
    let runtime;
    try {
      runtime = await mod.ModelRuntime.create({
        authPath: authFile, modelsPath: modelsFile, modelsStorePath: storeFile,
        allowModelNetwork: false, refreshOnCreate: false,
      });
    } catch { return "failed"; }
    let error: unknown;
    try { await runtime.logout(provider, { signal: ac.signal }); } catch (e) { error = e; }
    clearTimeout(timer);
    const gone = await confirmLoggedOut(authFile, provider, pre.entries);
    if (gone) return "ok";
    const name = typeof (error as { name?: unknown } | null)?.name === "string" ? String((error as { name: string }).name) : "";
    if (error !== undefined && (name === "AbortError" || ac.signal.aborted)) return "locked";
    return error === undefined ? "unsure" : "failed";
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<HelperWord> {
  const [mode, provider, entry, authFile, modelsFile, storeFile, replaceArg] = process.argv.slice(2);
  if (mode !== "login" && mode !== "logout") return "failed";
  if (!provider || !entry || !authFile || !modelsFile || !storeFile || (replaceArg !== "none" && replaceArg !== "key" && replaceArg !== "subscription")) return "failed";
  if (mode === "login") {
    let key: string;
    try { key = await readKeyFromStdin(); } catch (e) { return e instanceof KeyRefusal ? e.word : "bad_key"; }
    return runLogin(provider, entry, authFile, modelsFile, storeFile, replaceArg, key);
  }
  return runLogout(provider, entry, authFile, modelsFile, storeFile);
}

main().then((word) => { emitAndExit(word); }, () => { emitAndExit("failed"); });
