// Passphrase reading for backup/restore: --passphrase-file (0600, own uid, one trailing newline stripped)
// or an interactive raw-mode terminal reader with its own line editing. No passphrase text is ever echoed.
import { StringDecoder } from "node:string_decoder";
import { readPrivateBuffer } from "../privatefile.ts";
import { BackupError } from "./format.ts";

export interface TtyIn {
  isTTY?: boolean;
  setRawMode?(on: boolean): unknown;
  on(event: "data", cb: (b: Buffer) => void): unknown;
  off(event: "data", cb: (b: Buffer) => void): unknown;
  pause?(): unknown;
  resume?(): unknown;
}

export interface TtyOut { write(s: string): unknown }

// exactly ONE trailing \n or \r\n is removed (spec: so `echo pw > file` matches a terminal-typed one)
const stripOneNewline = (text: string): string => {
  if (text.endsWith("\r\n")) return text.slice(0, -2);
  if (text.endsWith("\n")) return text.slice(0, -1);
  return text;
};

const checkLength = (text: string, minLength?: number): void => {
  if (text.length === 0) throw new BackupError("passphrase is empty");
  if (minLength !== undefined && [...text].length < minLength) throw new BackupError(`passphrase must be at least ${minLength} characters`);
};

// one prompt line from a raw-mode terminal; restores the terminal on every exit path
const readLine = (input: TtyIn, output: TtyOut, prompt: string): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const chars: string[] = [];
    const decoder = new StringDecoder("utf8");
    let settled = false;
    // escape-sequence state carried across chunks: 0 = none, 1 = ESC seen, 2 = CSI (ESC [
    // params until a final byte @-~), 3 = SS3 (ESC O + one final byte). A sequence split
    // over two data events never leaks its [ or params into the passphrase.
    let esc = 0;

    const onExit = (): void => { restore(); };
    const restore = (): void => {
      try { input.setRawMode?.(false); } catch { /* restore is best effort */ }
      try { input.pause?.(); } catch { /* best effort */ }
      try { input.off("data", onData); } catch { /* best effort */ }
      process.removeListener("exit", onExit);
    };
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      restore();
      fn();
    };

    const onData = (chunk: Buffer): void => {
      let text: string;
      try {
        text = decoder.write(chunk);
        chunk.fill(0); // best effort: the decoded copy is what we own
      } catch (e) {
        finish(() => reject(e instanceof Error ? e : new Error(String(e))));
        return;
      }
      for (let i = 0; i < text.length; ) {
        const ch = String.fromCodePoint(text.codePointAt(i)!); // one code point (astral pairs included)
        i += ch.length;
        if (esc === 2) {
          if (ch >= "\x40" && ch <= "\x7e") esc = 0; // final byte
          continue; // params (and the final byte) are dropped
        }
        if (esc === 3) { esc = 0; continue; }
        if (esc === 1) {
          if (ch === "[") { esc = 2; continue; }
          if (ch === "O") { esc = 3; continue; }
          esc = 0; // a lone ESC is dropped; this code point is processed normally
        }
        if (ch === "\r" || ch === "\n") {
          finish(() => { output.write("\n"); resolve(chars.join("")); });
          return;
        }
        if (ch === "\x7f" || ch === "\b") { chars.pop(); continue; } // backspace: one code point
        if (ch === "\x03") { finish(() => reject(new BackupError("cancelled"))); return; } // Ctrl-C always cancels
        if (ch === "\x04") {
          if (chars.length === 0) { finish(() => reject(new BackupError("cancelled"))); return; }
          continue;
        }
        if (ch === "\x1b") { esc = 1; continue; }
        if (ch.length === 1 && ch.charCodeAt(0) < 0x20) { continue; } // other control characters are ignored
        chars.push(ch);
      }
    };

    try {
      output.write(prompt);
      input.setRawMode?.(true);
      input.resume?.();
      process.once("exit", onExit);
      input.on("data", onData);
    } catch (e) {
      finish(() => reject(e instanceof Error ? e : new Error(String(e))));
    }
  });

export async function readPassphrase(o: { file?: string; confirm: boolean; minLength?: number; input?: TtyIn; output?: TtyOut; uid?: number }): Promise<Buffer> {
  if (o.file !== undefined) {
    const r = readPrivateBuffer(o.file, 4096, { requireUid: o.uid ?? (process.getuid?.() ?? -1), requireMode: 0o600 });
    if (!r.ok) {
      throw new BackupError(r.reason === "missing" ? "passphrase file not found" : "passphrase file must be a regular file of yours with mode 0600");
    }
    const text = stripOneNewline(r.data.toString("utf8"));
    r.data.fill(0); // best effort: only the returned copy keeps the bytes
    checkLength(text, o.minLength);
    return Buffer.from(text, "utf8"); // confirm is ignored: a file is its own confirmation
  }

  const input = o.input ?? (process.stdin as unknown as TtyIn);
  const output = o.output ?? (process.stderr as unknown as TtyOut);
  if (!input.isTTY) throw new BackupError("no terminal: use --passphrase-file");

  const first = await readLine(input, output, "Passphrase: ");
  try {
    checkLength(first, o.minLength);
    if (!o.confirm) return Buffer.from(first, "utf8");
    const second = await readLine(input, output, "Repeat passphrase: ");
    if (Buffer.compare(Buffer.from(first, "utf8"), Buffer.from(second, "utf8")) !== 0) throw new BackupError("passphrases do not match");
    return Buffer.from(first, "utf8");
  } finally {
    // best effort: the strings stay until GC, but the intermediate comparison buffers are gone
  }
}
